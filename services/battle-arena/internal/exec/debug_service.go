package exec

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"cosmodex/battle-arena/internal/db"
	"cosmodex/battle-arena/internal/guard"
	"cosmodex/battle-arena/internal/judge"
	"cosmodex/battle-arena/internal/types"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

var (
	ErrProblemNotFound = errors.New("debug problem not found")
	ErrCooldownActive  = errors.New("run cooldown active")
	ErrInFlight        = errors.New("execution already in progress for user")
	ErrInvalidInput    = errors.New("invalid execution input")
)

type DebugService struct {
	repo       *db.ProblemRepo
	redis      *redis.Client
	runnerHTTP *http.Client
	inFlight   sync.Map
}

func NewDebugService(repo *db.ProblemRepo, rdb *redis.Client, runnerSockPath string) *DebugService {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", runnerSockPath)
		},
	}
	return &DebugService{
		repo:  repo,
		redis: rdb,
		runnerHTTP: &http.Client{
			Transport: transport,
			Timeout:   20 * time.Second,
		},
	}
}

func (s *DebugService) CheckRunnerHealth(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/health", nil)
	if err != nil {
		return err
	}
	resp, err := s.runnerHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("runner health returned %d", resp.StatusCode)
	}
	return nil
}

func normalizeForCache(code string) string {
	return strings.ReplaceAll(strings.TrimSpace(code), "\r\n", "\n")
}

func selectCases(all []types.DebugJudgeCase, mode string) []types.DebugJudgeCase {
	if mode != "run" {
		out := make([]types.DebugJudgeCase, len(all))
		copy(out, all)
		return out
	}
	out := make([]types.DebugJudgeCase, 0, len(all))
	for _, c := range all {
		if c.IsPublic {
			out = append(out, c)
		}
	}
	return out
}

func filterPublicCases(cases []types.DebugCaseResult) []types.DebugCaseResult {
	out := make([]types.DebugCaseResult, 0, len(cases))
	for _, c := range cases {
		if c.IsPublic {
			out = append(out, c)
		}
	}
	return out
}

// SanitizeAndValidateResult enforces expected case counts for decisive verdicts and
// strips hidden details/stdout for submit mode.
func SanitizeAndValidateResult(result *types.ExecuteResponse, mode string, expectedCount int) {
	if result == nil {
		return
	}
	if result.Status == "ACCEPTED" || result.Status == "WRONG_ANSWER" {
		if !judge.ValidateExpectedCount(result.TotalCount, expectedCount) || len(result.TestCases) != expectedCount {
			result.Status = "RUNNER_ERROR"
			result.PassedCount = 0
			result.TestCases = nil
			result.Stderr = "Invalid verdict count returned by sandbox runner."
		}
	}
	if mode == "submit" {
		result.Stdout = ""
		result.TestCases = filterPublicCases(result.TestCases)
	}
}

func buildCacheKey(problemID, lang, mode, code string) string {
	sum := sha256.Sum256([]byte(problemID + ":" + lang + ":v3:" + mode + ":" + normalizeForCache(code)))
	return "debug:cache:" + problemID + ":" + lang + ":v3:" + mode + ":" + hex.EncodeToString(sum[:])
}

func (s *DebugService) Execute(ctx context.Context, req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error) {
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode != "run" && mode != "submit" {
		return nil, 0, fmt.Errorf("%w: mode must be 'run' or 'submit'", ErrInvalidInput)
	}
	if strings.TrimSpace(req.ProblemID) == "" {
		return nil, 0, fmt.Errorf("%w: problemId is required", ErrInvalidInput)
	}

	problem, err := s.repo.GetDebugVariant(ctx, req.ProblemID, req.Language)
	if err != nil {
		return nil, 0, err
	}
	if problem == nil || problem.ProblemType != "debug" || problem.Language == nil || problem.DebugConfig == nil {
		return nil, 0, ErrProblemNotFound
	}
	if !problem.IsActive {
		return nil, 0, fmt.Errorf("%w: problem or variant is inactive", ErrInvalidInput)
	}

	lang := *problem.Language
	if err := guard.ValidateCode(lang, req.Code); err != nil {
		return nil, 0, fmt.Errorf("%w: %v", ErrInvalidInput, err)
	}

	selectedCases := selectCases(problem.DebugConfig.Judge.Cases, mode)
	if problem.DebugConfig.Judge.WorkerTemplate == "" || len(selectedCases) == 0 {
		return nil, 0, fmt.Errorf("problem judge config missing for mode %s", mode)
	}

	userKey := strings.TrimSpace(req.UserID)
	if userKey != "" {
		if _, loaded := s.inFlight.LoadOrStore(userKey, true); loaded {
			return nil, 0, ErrInFlight
		}
		defer s.inFlight.Delete(userKey)

		if mode == "run" && s.redis != nil {
			cooldownKey := "debug:cooldown:run:" + userKey
			ok, err := s.redis.SetNX(ctx, cooldownKey, "1", 4*time.Second).Result()
			if err == nil && !ok {
				ttl, _ := s.redis.TTL(ctx, cooldownKey).Result()
				secs := int64(ttl.Seconds())
				if secs < 1 {
					secs = 1
				}
				return nil, secs, ErrCooldownActive
			}
		}
	}

	cacheKey := buildCacheKey(problem.ID, lang, mode, req.Code)

	if s.redis != nil {
		if raw, err := s.redis.Get(ctx, cacheKey).Result(); err == nil && raw != "" {
			var cached types.ExecuteResponse
			if err := json.Unmarshal([]byte(raw), &cached); err == nil {
				cached.Cached = true
				SanitizeAndValidateResult(&cached, mode, len(selectedCases))
				if cached.Status != "RUNNER_ERROR" {
					return &cached, 0, nil
				}
			}
		}
	}

	runnerReq := types.RunnerExecuteRequest{
		JobID:          uuid.NewString(),
		Language:       lang,
		UserFilename:   problem.DebugConfig.Filename,
		UserSource:     req.Code,
		WorkerFilename: problem.DebugConfig.Judge.WorkerFilename,
		WorkerSource:   problem.DebugConfig.Judge.WorkerTemplate,
		Cases:          selectedCases,
		SuppressStdout: mode == "submit",
		TimeLimitSec:   problem.TimeLimitSec,
		MemoryLimitMb:  problem.MemoryLimitMb,
	}

	payload, err := json.Marshal(runnerReq)
	if err != nil {
		return nil, 0, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix/execute", bytes.NewReader(payload))
	if err != nil {
		return nil, 0, err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	httpResp, err := s.runnerHTTP.Do(httpReq)
	if err != nil {
		return nil, 0, fmt.Errorf("sandbox runner unreachable: %w", err)
	}
	defer httpResp.Body.Close()

	if httpResp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("sandbox runner returned status %d", httpResp.StatusCode)
	}

	var result types.ExecuteResponse
	if err := json.NewDecoder(httpResp.Body).Decode(&result); err != nil {
		return nil, 0, err
	}
	result.Cached = false

	// Validate BEFORE caching so tampered/corrupt verdicts are never cached.
	if result.Status == "ACCEPTED" || result.Status == "WRONG_ANSWER" {
		if !judge.ValidateExpectedCount(result.TotalCount, len(selectedCases)) || len(result.TestCases) != len(selectedCases) {
			result.Status = "RUNNER_ERROR"
			result.PassedCount = 0
			result.TestCases = nil
			result.Stderr = "Invalid verdict count returned by sandbox runner."
		}
	}

	if s.redis != nil && result.Status != "RUNNER_ERROR" {
		if encoded, err := json.Marshal(result); err == nil {
			_ = s.redis.Set(ctx, cacheKey, encoded, 10*time.Minute).Err()
		}
	}

	SanitizeAndValidateResult(&result, mode, len(selectedCases))
	return &result, 0, nil
}
