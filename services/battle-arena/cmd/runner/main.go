package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"cosmodex/battle-arena/internal/judge"
	"cosmodex/battle-arena/internal/runnerparse"
	"cosmodex/battle-arena/internal/types"
)

const (
	sandboxUID        = 65001
	sandboxGID        = 65001
	runsBase          = "/tmp/runs"
	maxReplyLineBytes = 64 * 1024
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
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512*1024)).Decode(&req); err != nil {
		http.Error(w, "invalid request payload", http.StatusBadRequest)
		return
	}

	if req.JobID == "" || req.Language == "" || req.UserSource == "" || req.WorkerSource == "" || len(req.Cases) == 0 {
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

func defaultUserFilename(lang string) string {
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

func defaultWorkerFilename(lang string) string {
	switch lang {
	case "python":
		return "__cdx_worker.py"
	case "javascript":
		return "__cdx_worker.js"
	case "java":
		return "DebugWorker.java"
	case "cpp":
		return "__cdx_worker.cpp"
	default:
		return "__cdx_worker.txt"
	}
}

func sandboxEnv(workDir string) []string {
	return []string{
		"PATH=/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"HOME=" + workDir,
		"TMPDIR=" + workDir,
		"LANG=C.UTF-8",
	}
}

func runSubprocess(ctx context.Context, workDir string, bin string, args ...string) (string, string, bool, int, error) {
	stdoutBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStdoutBytes)
	stderrBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStderrBytes)

	cmd := exec.Command(bin, args...)
	cmd.Dir = workDir
	cmd.Env = sandboxEnv(workDir)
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

func runJudgedWorker(
	ctx context.Context,
	workDir string,
	cases []types.DebugJudgeCase,
	bin string,
	args ...string,
) ([]types.DebugCaseResult, int, string, string, bool, int, error) {
	stdoutBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStdoutBytes)
	stderrBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStderrBytes)

	inR, inW, err := os.Pipe()
	if err != nil {
		return nil, 0, "", err.Error(), false, -1, err
	}
	protoR, protoW, err := os.Pipe()
	if err != nil {
		_ = inR.Close()
		_ = inW.Close()
		return nil, 0, "", err.Error(), false, -1, err
	}

	cmd := exec.Command(bin, args...)
	cmd.Dir = workDir
	cmd.Env = sandboxEnv(workDir)
	cmd.Stdin = inR
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf
	// ExtraFiles[0] is exposed to the child process as fd 3.
	cmd.ExtraFiles = []*os.File{protoW}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setpgid: true,
		Credential: &syscall.Credential{
			Uid: sandboxUID,
			Gid: sandboxGID,
		},
	}

	if err := cmd.Start(); err != nil {
		_ = inR.Close()
		_ = inW.Close()
		_ = protoR.Close()
		_ = protoW.Close()
		return nil, 0, "", err.Error(), false, -1, err
	}

	// Close child ends in parent so EOF propagates cleanly on exit/crash.
	_ = inR.Close()
	_ = protoW.Close()

	waitDone := make(chan error, 1)
	go func() {
		waitDone <- cmd.Wait()
	}()

	var timedOut atomic.Bool
	stopWatch := make(chan struct{})
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		select {
		case <-ctx.Done():
			timedOut.Store(true)
			if cmd.Process != nil {
				_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			}
		case <-stopWatch:
		}
	}()

	scanner := bufio.NewScanner(protoR)
	scanner.Buffer(make([]byte, 4096), maxReplyLineBytes)

	results := make([]types.DebugCaseResult, 0, len(cases))
	passed := 0
	var protoErr error

	for _, tc := range cases {
		reqBytes, mErr := json.Marshal(types.WorkerRequest{
			Action: tc.Action,
			Input:  tc.Input,
		})
		if mErr != nil {
			protoErr = mErr
			break
		}
		reqBytes = append(reqBytes, '\n')
		if _, wErr := inW.Write(reqBytes); wErr != nil {
			protoErr = wErr
			break
		}

		if !scanner.Scan() {
			if sErr := scanner.Err(); sErr != nil {
				protoErr = sErr
			} else {
				protoErr = io.EOF
			}
			break
		}

		line := scanner.Bytes()
		var reply types.WorkerResponse
		if uErr := json.Unmarshal(line, &reply); uErr != nil {
			protoErr = fmt.Errorf("invalid worker reply JSON: %w", uErr)
			break
		}

		if !reply.OK {
			results = append(results, judge.BuildCaseResult(tc, false, "", strings.TrimSpace(reply.Error)))
			continue
		}

		matched, formattedActual, cmpErr := judge.CompareValue(reply.Value, tc.Expected, tc.Tolerance)
		if cmpErr != nil {
			results = append(results, judge.BuildCaseResult(tc, false, "", cmpErr.Error()))
			continue
		}
		if matched {
			passed++
			results = append(results, judge.BuildCaseResult(tc, true, formattedActual, ""))
		} else {
			// Value mismatches are represented by Expected vs Actual; reserve Error for actual runtime/parse errors.
			results = append(results, judge.BuildCaseResult(tc, false, formattedActual, ""))
		}
	}

	_ = inW.Close()
	if protoErr != nil && cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	waitErr := <-waitDone
	close(stopWatch)
	<-watchDone
	_ = protoR.Close()

	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		timedOut.Store(true)
	}

	exitCode := 0
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
			if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok && ws.Signaled() && ws.Signal() == syscall.SIGXCPU {
				timedOut.Store(true)
			}
			if exitCode == 152 {
				timedOut.Store(true)
			}
		} else {
			exitCode = -1
		}
	}

	if protoErr != nil {
		return results, passed, stdoutBuf.String(), stderrBuf.String(), timedOut.Load(), exitCode, protoErr
	}
	return results, passed, stdoutBuf.String(), stderrBuf.String(), timedOut.Load(), exitCode, waitErr
}

func safeBaseName(raw, fallback string) string {
	base := filepath.Base(strings.TrimSpace(raw))
	if base == "" || base == "." || base == ".." {
		return fallback
	}
	return base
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

	userFile := safeBaseName(req.UserFilename, defaultUserFilename(req.Language))
	workerFile := safeBaseName(req.WorkerFilename, defaultWorkerFilename(req.Language))
	if userFile == workerFile {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: "user and worker filenames must differ", ExecTimeMs: time.Since(start).Milliseconds()}
	}

	userPath := filepath.Join(jobDir, userFile)
	if err := os.WriteFile(userPath, []byte(req.UserSource), 0o644); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	_ = os.Chown(userPath, sandboxUID, sandboxGID)

	workerPath := filepath.Join(jobDir, workerFile)
	if err := os.WriteFile(workerPath, []byte(req.WorkerSource), 0o644); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	_ = os.Chown(workerPath, sandboxUID, sandboxGID)

	cpuLimit := fmt.Sprintf("%d:%d", req.TimeLimitSec, req.TimeLimitSec+1)
	compileTimeout := 6 * time.Second
	runTimeout := time.Duration(req.TimeLimitSec)*time.Second + 500*time.Millisecond

	var (
		results  []types.DebugCaseResult
		passed   int
		stdout   string
		stderr   string
		timedOut bool
		exitCode int
		runErr   error
	)

	switch req.Language {
	case "python":
		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		results, passed, stdout, stderr, timedOut, exitCode, runErr = runJudgedWorker(
			ctx, jobDir, req.Cases,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=64", "--nproc=24",
			"--", "python3", "-I", "-B", workerFile,
		)

	case "javascript":
		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		results, passed, stdout, stderr, timedOut, exitCode, runErr = runJudgedWorker(
			ctx, jobDir, req.Cases,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=64", "--nproc=24",
			"--", "node", "--max-old-space-size=96", workerFile,
		)

	case "java":
		compCtx, compCancel := context.WithTimeout(parentCtx, compileTimeout)
		_, compErrOut, compTimedOut, compCode, compErr := runSubprocess(
			compCtx, jobDir,
			"prlimit", "--cpu=6:7", "--fsize=33554432", "--nofile=128", "--nproc=64",
			"--", "javac", "-J-Xmx128m", "-J-XX:ActiveProcessorCount=1", userFile, workerFile,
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

		workerClass := strings.TrimSuffix(workerFile, ".java")
		ctx, cancel := context.WithTimeout(parentCtx, runTimeout)
		defer cancel()
		results, passed, stdout, stderr, timedOut, exitCode, runErr = runJudgedWorker(
			ctx, jobDir, req.Cases,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=128", "--nproc=64",
			"--", "java", "--add-opens=java.base/java.io=ALL-UNNAMED", "-Xmx128m", "-XX:MaxMetaspaceSize=64m", "-XX:ActiveProcessorCount=1", workerClass,
		)

	case "cpp":
		compCtx, compCancel := context.WithTimeout(parentCtx, compileTimeout)
		_, compErrOut, compTimedOut, compCode, compErr := runSubprocess(
			compCtx, jobDir,
			"prlimit", "--cpu=6:7", "--fsize=33554432", "--nofile=64", "--nproc=24",
			"--", "g++", "-O0", "-std=c++17", workerFile, "-o", "runner",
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
		results, passed, stdout, stderr, timedOut, exitCode, runErr = runJudgedWorker(
			ctx, jobDir, req.Cases,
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
	outStdout := strings.TrimSpace(stdout)
	if req.SuppressStdout {
		outStdout = ""
	}
	outStderr := strings.TrimSpace(stderr)

	if timedOut {
		return types.ExecuteResponse{
			Status:     "TLE",
			Stdout:     outStdout,
			Stderr:     outStderr,
			TimedOut:   true,
			ExecTimeMs: elapsed,
		}
	}

	if len(results) != len(req.Cases) {
		errMsg := outStderr
		if errMsg == "" && runErr != nil {
			errMsg = fmt.Sprintf("worker stopped before completing tests (exit %d: %v)", exitCode, runErr)
		}
		return types.ExecuteResponse{
			Status:     "RUNTIME_ERROR",
			TotalCount: len(req.Cases),
			Stdout:     outStdout,
			Stderr:     errMsg,
			ExecTimeMs: elapsed,
		}
	}

	status := "WRONG_ANSWER"
	if passed == len(req.Cases) && len(req.Cases) > 0 {
		status = "ACCEPTED"
	}

	return types.ExecuteResponse{
		Status:      status,
		PassedCount: passed,
		TotalCount:  len(req.Cases),
		Stdout:      outStdout,
		Stderr:      outStderr,
		ExecTimeMs:  elapsed,
		TestCases:   results,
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
