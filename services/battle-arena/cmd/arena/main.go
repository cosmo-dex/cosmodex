package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"cosmodex/battle-arena/internal/arena"
	"cosmodex/battle-arena/internal/auth"
	"cosmodex/battle-arena/internal/db"
	dbgexec "cosmodex/battle-arena/internal/exec"
	"cosmodex/battle-arena/internal/types"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func envSeconds(key string, fallbackSec int) time.Duration {
	if raw := strings.TrimSpace(os.Getenv(key)); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			return time.Duration(v) * time.Second
		}
	}
	return time.Duration(fallbackSec) * time.Second
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "3001"
	}

	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		log.Fatal("DATABASE_URL is required")
	}
	redisURL := os.Getenv("REDIS_URL")
	if redisURL == "" {
		redisURL = "redis://localhost:6379"
	}
	runnerSock := os.Getenv("RUNNER_SOCKET_PATH")
	if runnerSock == "" {
		runnerSock = "/var/run/cdx/runner.sock"
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	pgPool, err := pgxpool.New(ctx, databaseURL)
	cancel()
	if err != nil {
		log.Fatalf("failed to connect postgres: %v", err)
	}
	defer pgPool.Close()

	opt, err := redis.ParseURL(redisURL)
	if err != nil {
		log.Fatalf("invalid REDIS_URL: %v", err)
	}
	rdb := redis.NewClient(opt)
	defer rdb.Close()

	isProd := strings.EqualFold(os.Getenv("NODE_ENV"), "production") || strings.EqualFold(os.Getenv("APP_ENV"), "production")
	rawJWTSecret := os.Getenv("JWT_SECRET")
	jwtSecret, err := auth.ValidateJWTSecret(rawJWTSecret, isProd)
	if err != nil {
		log.Fatalf("invalid JWT_SECRET configuration: %v", err)
	}
	if strings.TrimSpace(rawJWTSecret) == "" && !isProd {
		log.Printf("warning: JWT_SECRET unset, using development fallback matching /api/battle/token")
	}

	repo := db.NewProblemRepo(pgPool)
	matchRepo := db.NewMatchRepo(pgPool)
	debugSvc := dbgexec.NewDebugService(repo, rdb, runnerSock)
	arenaMgr := arena.NewManager(repo, matchRepo, debugSvc, rdb, arena.RoomTiming{
		ReadyTimeout:    envSeconds("DEBUG_READY_TIMEOUT_SEC", 25),
		MatchDuration:   envSeconds("DEBUG_MATCH_DURATION_SEC", 600),
		DisconnectGrace: envSeconds("DEBUG_DISCONNECT_GRACE_SEC", 20),
		SyncInterval:    envSeconds("DEBUG_STATE_SYNC_SEC", 10),
	})

	mux := http.NewServeMux()

	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		rawToken := strings.TrimSpace(r.URL.Query().Get("token"))
		if rawToken == "" {
			rawToken = strings.TrimSpace(r.Header.Get("Authorization"))
		}
		claims, err := auth.VerifyToken(rawToken, jwtSecret)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": err.Error()})
			return
		}
		arenaMgr.ServeWS(w, r, claims.UserID, claims.Username)
	})

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		hCtx, hCancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer hCancel()

		dbStatus := "OK"
		if err := pgPool.Ping(hCtx); err != nil {
			dbStatus = "ERROR"
		}
		cacheStatus := "OK"
		if err := rdb.Ping(hCtx).Err(); err != nil {
			cacheStatus = "ERROR"
		}
		runnerStatus := "OK"
		if err := debugSvc.CheckRunnerHealth(hCtx); err != nil {
			runnerStatus = "ERROR"
		}

		overall := "OK"
		code := http.StatusOK
		if dbStatus != "OK" || cacheStatus != "OK" || runnerStatus != "OK" {
			overall = "DEGRADED"
			code = http.StatusServiceUnavailable
		}

		writeJSON(w, code, map[string]any{
			"status": overall,
			"services": map[string]string{
				"database": dbStatus,
				"cache":    cacheStatus,
				"runner":   runnerStatus,
			},
		})
	})

	mux.HandleFunc("/api/problems/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Method not allowed"})
			return
		}
		rawID := strings.TrimPrefix(r.URL.Path, "/api/problems/")
		rawID = strings.Trim(rawID, "/")
		if _, err := uuid.Parse(rawID); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid problem ID"})
			return
		}

		langParam := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("lang")))
		var prob *types.ProblemRecord
		var err error
		if langParam != "" {
			if _, ok := arena.NormalizeLanguage(langParam); !ok || langParam == "any" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid language"})
				return
			}
			prob, err = repo.GetDebugVariant(r.Context(), rawID, langParam)
		} else {
			prob, err = repo.GetProblemByID(r.Context(), rawID)
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Database error"})
			return
		}
		if prob == nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Problem not found"})
			return
		}
		writeJSON(w, http.StatusOK, prob)
	})

	if strings.EqualFold(os.Getenv("ENABLE_DEBUG_EXECUTE_HTTP"), "true") {
		debugExecSecret := strings.TrimSpace(os.Getenv("DEBUG_EXECUTE_SECRET"))
		if debugExecSecret == "" {
			log.Printf("warning: ENABLE_DEBUG_EXECUTE_HTTP=true but DEBUG_EXECUTE_SECRET is unset; /api/debug/execute will fail closed (503)")
		}
		mux.HandleFunc("/api/debug/execute", func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Method not allowed"})
				return
			}
			if debugExecSecret == "" {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "DEBUG_EXECUTE_SECRET is not configured"})
				return
			}
			providedKey := strings.TrimSpace(r.Header.Get("X-Debug-Execute-Key"))
			if providedKey == "" {
				authHdr := strings.TrimSpace(r.Header.Get("Authorization"))
				if strings.HasPrefix(authHdr, "Bearer ") {
					providedKey = strings.TrimSpace(strings.TrimPrefix(authHdr, "Bearer "))
				}
			}
			if len(providedKey) != len(debugExecSecret) || subtle.ConstantTimeCompare([]byte(providedKey), []byte(debugExecSecret)) != 1 {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Unauthorized"})
				return
			}
			var req types.DebugExecuteHTTPRequest
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024)).Decode(&req); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid JSON body"})
				return
			}
			if strings.TrimSpace(req.UserID) == "" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "userId is required"})
				return
			}

			resp, retryAfter, err := debugSvc.Execute(r.Context(), req)
			if err != nil {
				switch {
				case errors.Is(err, dbgexec.ErrProblemNotFound):
					writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
				case errors.Is(err, dbgexec.ErrInvalidInput):
					writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
				case errors.Is(err, dbgexec.ErrCooldownActive):
					writeJSON(w, http.StatusTooManyRequests, map[string]any{
						"error":         err.Error(),
						"retryAfterSec": retryAfter,
					})
				case errors.Is(err, dbgexec.ErrInFlight):
					writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
				default:
					writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
				}
				return
			}
			writeJSON(w, http.StatusOK, resp)
		})
	}

	server := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		log.Printf("battle-arena listening on :%s (debug_http=%v)", port, strings.EqualFold(os.Getenv("ENABLE_DEBUG_EXECUTE_HTTP"), "true"))
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server failed: %v", err)
		}
	}()

	<-stop
	arenaMgr.Shutdown()
	sCtx, sCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer sCancel()
	_ = server.Shutdown(sCtx)
}
