package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"cosmodex/battle-arena/internal/runnerparse"
	"cosmodex/battle-arena/internal/types"
)

const (
	sandboxUID = 65001
	sandboxGID = 65001
	runsBase   = "/tmp/runs"
)

func envInt(key string, fallback int) int {
	if raw := strings.TrimSpace(os.Getenv(key)); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			return v
		}
	}
	return fallback
}

type runnerServer struct {
	sem chan struct{}
}

func (s *runnerServer) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"status":"OK"}`))
}

func (s *runnerServer) handleExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req types.RunnerExecuteRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&req); err != nil {
		http.Error(w, "invalid request payload", http.StatusBadRequest)
		return
	}

	if req.JobID == "" || req.Language == "" || req.Source == "" || req.Nonce == "" {
		http.Error(w, "missing required execution fields", http.StatusBadRequest)
		return
	}
	if req.TimeLimitSec <= 0 || req.TimeLimitSec > 10 {
		req.TimeLimitSec = 4
	}

	waitTimer := time.NewTimer(10 * time.Second)
	select {
	case s.sem <- struct{}{}:
		waitTimer.Stop()
		defer func() { <-s.sem }()
	case <-waitTimer.C:
		http.Error(w, "sandbox runner busy", http.StatusServiceUnavailable)
		return
	case <-r.Context().Done():
		waitTimer.Stop()
		return
	}

	resp := executeInSandbox(r.Context(), req)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func defaultFilename(lang string) string {
	switch lang {
	case "python":
		return "solution.py"
	case "javascript":
		return "solution.js"
	case "java":
		return "BookingEngine.java"
	case "cpp":
		return "solution.cpp"
	default:
		return "solution.txt"
	}
}

func runSubprocess(ctx context.Context, workDir string, bin string, args ...string) (string, string, bool, int, error) {
	stdoutBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStdoutBytes)
	stderrBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStderrBytes)

	cmd := exec.Command(bin, args...)
	cmd.Dir = workDir
	cmd.Env = []string{
		"PATH=/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"HOME=/tmp",
		"LANG=C.UTF-8",
	}
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setpgid: true,
		Credential: &syscall.Credential{
			Uid: sandboxUID,
			Gid: sandboxGID,
		},
	}

	if err := cmd.Start(); err != nil {
		return "", err.Error(), false, -1, err
	}

	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()

	var timedOut bool
	var waitErr error
	select {
	case waitErr = <-done:
	case <-ctx.Done():
		timedOut = true
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		waitErr = <-done
	}

	exitCode := 0
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
			if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok && ws.Signaled() && ws.Signal() == syscall.SIGXCPU {
				timedOut = true
			}
			if exitCode == 152 {
				timedOut = true
			}
		} else {
			exitCode = -1
		}
	}
	return stdoutBuf.String(), stderrBuf.String(), timedOut, exitCode, waitErr
}

func executeInSandbox(parentCtx context.Context, req types.RunnerExecuteRequest) types.ExecuteResponse {
	start := time.Now()

	safeJobID := filepath.Base(req.JobID)
	jobDir := filepath.Join(runsBase, safeJobID)
	if err := os.MkdirAll(jobDir, 0o770); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	defer os.RemoveAll(jobDir)
	_ = os.Chown(jobDir, 0, sandboxGID)
	_ = os.Chmod(jobDir, 0o770)

	filename := filepath.Base(req.Filename)
	if filename == "" || filename == "." || filename == ".." {
		filename = defaultFilename(req.Language)
	}
	srcPath := filepath.Join(jobDir, filename)
	if err := os.WriteFile(srcPath, []byte(req.Source), 0o644); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	_ = os.Chown(srcPath, sandboxUID, sandboxGID)

	cpuLimit := fmt.Sprintf("%d:%d", req.TimeLimitSec, req.TimeLimitSec+1)
	compileTimeout := 6 * time.Second
	runTimeout := time.Duration(req.TimeLimitSec)*time.Second + 500*time.Millisecond

	var stdout, stderr string
	var timedOut bool
	var exitCode int
	var runErr error

	switch req.Language {
	case "python":
		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		stdout, stderr, timedOut, exitCode, runErr = runSubprocess(
			ctx, jobDir,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=64", "--nproc=24",
			"--", "python3", "-I", "-B", filename,
		)

	case "javascript":
		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		stdout, stderr, timedOut, exitCode, runErr = runSubprocess(
			ctx, jobDir,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=64", "--nproc=24",
			"--", "node", "--max-old-space-size=96", filename,
		)

	case "java":
		compCtx, compCancel := context.WithTimeout(parentCtx, compileTimeout)
		_, compErrOut, compTimedOut, compCode, compErr := runSubprocess(
			compCtx, jobDir,
			"prlimit", "--cpu=6:7", "--fsize=33554432", "--nofile=128", "--nproc=64",
			"--", "javac", "-J-Xmx128m", "-J-XX:ActiveProcessorCount=1", filename,
		)
		compCancel()
		if compTimedOut {
			return types.ExecuteResponse{
				Status:       "TLE",
				CompileError: "Java compilation timed out",
				TimedOut:     true,
				ExecTimeMs:   time.Since(start).Milliseconds(),
			}
		}
		if compErr != nil || compCode != 0 {
			return types.ExecuteResponse{
				Status:       "COMPILE_ERROR",
				CompileError: strings.TrimSpace(compErrOut),
				Stderr:       strings.TrimSpace(compErrOut),
				ExecTimeMs:   time.Since(start).Milliseconds(),
			}
		}

		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		stdout, stderr, timedOut, exitCode, runErr = runSubprocess(
			ctx, jobDir,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=128", "--nproc=64",
			"--", "java", "-Xmx128m", "-XX:MaxMetaspaceSize=64m", "-XX:ActiveProcessorCount=1", "DebugHarness",
		)

	case "cpp":
		compCtx, compCancel := context.WithTimeout(parentCtx, compileTimeout)
		_, compErrOut, compTimedOut, compCode, compErr := runSubprocess(
			compCtx, jobDir,
			"prlimit", "--cpu=6:7", "--fsize=33554432", "--nofile=64", "--nproc=24",
			"--", "g++", "-O0", "-std=c++17", filename, "-o", "runner",
		)
		compCancel()
		if compTimedOut {
			return types.ExecuteResponse{
				Status:       "TLE",
				CompileError: "C++ compilation timed out",
				TimedOut:     true,
				ExecTimeMs:   time.Since(start).Milliseconds(),
			}
		}
		if compErr != nil || compCode != 0 {
			return types.ExecuteResponse{
				Status:       "COMPILE_ERROR",
				CompileError: strings.TrimSpace(compErrOut),
				Stderr:       strings.TrimSpace(compErrOut),
				ExecTimeMs:   time.Since(start).Milliseconds(),
			}
		}

		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		stdout, stderr, timedOut, exitCode, runErr = runSubprocess(
			ctx, jobDir,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=64", "--nproc=16",
			"--", "./runner",
		)

	default:
		return types.ExecuteResponse{
			Status:     "RUNNER_ERROR",
			Stderr:     fmt.Sprintf("unsupported language: %s", req.Language),
			ExecTimeMs: time.Since(start).Milliseconds(),
		}
	}

	elapsed := time.Since(start).Milliseconds()

	if timedOut {
		return types.ExecuteResponse{
			Status:     "TLE",
			Stdout:     stdout,
			Stderr:     stderr,
			TimedOut:   true,
			ExecTimeMs: elapsed,
		}
	}

	cleanedStdout, verdict, ok := runnerparse.ExtractVerdict(stdout, req.Nonce)
	if !ok {
		errMsg := strings.TrimSpace(stderr)
		if errMsg == "" && runErr != nil {
			errMsg = fmt.Sprintf("process exited with status %d (%v)", exitCode, runErr)
		}
		return types.ExecuteResponse{
			Status:     "RUNTIME_ERROR",
			Stdout:     cleanedStdout,
			Stderr:     errMsg,
			ExecTimeMs: elapsed,
		}
	}

	status := "WRONG_ANSWER"
	if verdict.PassedCount == verdict.TotalCount && verdict.TotalCount > 0 {
		status = "ACCEPTED"
	}

	return types.ExecuteResponse{
		Status:      status,
		PassedCount: verdict.PassedCount,
		TotalCount:  verdict.TotalCount,
		Stdout:      cleanedStdout,
		Stderr:      strings.TrimSpace(stderr),
		ExecTimeMs:  elapsed,
		TestCases:   verdict.Cases,
	}
}

func main() {
	sockPath := os.Getenv("RUNNER_SOCKET_PATH")
	if sockPath == "" {
		sockPath = "/var/run/cdx/runner.sock"
	}

	sockDir := filepath.Dir(sockPath)
	if err := os.MkdirAll(sockDir, 0o750); err != nil {
		log.Fatalf("failed to create socket dir: %v", err)
	}
	_ = os.Chown(sockDir, 0, 1000)
	_ = os.Chmod(sockDir, 0o750)
	_ = os.Remove(sockPath)

	if err := os.MkdirAll(runsBase, 0o777); err != nil {
		log.Fatalf("failed to create runs base dir: %v", err)
	}

	listener, err := net.Listen("unix", sockPath)
	if err != nil {
		log.Fatalf("failed to listen on unix socket %s: %v", sockPath, err)
	}
	if err := os.Chown(sockPath, 0, 1000); err != nil {
		log.Fatalf("failed to chown socket: %v", err)
	}
	if err := os.Chmod(sockPath, 0o660); err != nil {
		log.Fatalf("failed to chmod socket: %v", err)
	}

	maxConcurrent := envInt("RUNNER_MAX_CONCURRENT", 4)
	srv := &runnerServer{
		sem: make(chan struct{}, maxConcurrent),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/health", srv.handleHealth)
	mux.HandleFunc("/execute", srv.handleExecute)

	httpServer := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		log.Printf("sandbox-runner listening on unix://%s (maxConcurrent=%d)", sockPath, maxConcurrent)
		if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("runner server error: %v", err)
		}
	}()

	<-stop
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
	_ = os.Remove(sockPath)
}
