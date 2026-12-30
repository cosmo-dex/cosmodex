package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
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
	sandboxUIDBase    = 65001
	sandboxUIDPool    = 8
	runsBase          = "/tmp/runs"
	maxReplyLineBytes = 64 * 1024
	defaultTimeSec    = 4
	maxTimeSec        = 10
	defaultMemMb      = 128
	minMemMb          = 64
	maxMemMb          = 512
)

func envInt(key string, fallback int) int {
	if raw := strings.TrimSpace(os.Getenv(key)); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			return v
		}
	}
	return fallback
}

func slotCredential(slotIdx int) (uint32, uint32) {
	if slotIdx < 0 {
		slotIdx = 0
	}
	id := uint32(sandboxUIDBase + (slotIdx % sandboxUIDPool))
	return id, id
}

func normalizeLimits(timeSec, memMb int) (int, int) {
	if timeSec <= 0 {
		timeSec = defaultTimeSec
	} else if timeSec > maxTimeSec {
		timeSec = maxTimeSec
	}
	if memMb <= 0 {
		memMb = defaultMemMb
	} else if memMb < minMemMb {
		memMb = minMemMb
	} else if memMb > maxMemMb {
		memMb = maxMemMb
	}
	return timeSec, memMb
}

func newCaseToken() string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b[:])
}

type runnerServer struct {
	slots chan int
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
	req.TimeLimitSec, req.MemoryLimitMb = normalizeLimits(req.TimeLimitSec, req.MemoryLimitMb)

	waitTimer := time.NewTimer(10 * time.Second)
	var slotIdx int
	select {
	case slotIdx = <-s.slots:
		waitTimer.Stop()
		defer func() { s.slots <- slotIdx }()
	case <-waitTimer.C:
		http.Error(w, "sandbox runner busy", http.StatusServiceUnavailable)
		return
	case <-r.Context().Done():
		waitTimer.Stop()
		return
	}

	resp := executeInSandbox(r.Context(), req, slotIdx)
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

// sanitizeCompileError strips internal sandbox directories and drops lines exposing host paths
// or worker adapter filenames from javac/g++ diagnostics.
func sanitizeCompileError(raw, workDir, workerFile string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if workDir != "" {
		trimmed = strings.ReplaceAll(trimmed, workDir+string(filepath.Separator), "")
		trimmed = strings.ReplaceAll(trimmed, workDir, "")
	}

	lines := strings.Split(trimmed, "\n")
	kept := make([]string, 0, len(lines))
	sensitiveFragments := []string{"/etc/", "/proc/", "/sys/", "/var/run/cdx", "__cdx_worker", "DebugWorker"}
	if workerFile != "" {
		sensitiveFragments = append(sensitiveFragments, workerFile)
	}

	for _, line := range lines {
		lower := strings.ToLower(line)
		redact := false
		for _, frag := range sensitiveFragments {
			if strings.Contains(lower, strings.ToLower(frag)) {
				redact = true
				break
			}
		}
		if redact {
			continue
		}
		kept = append(kept, line)
	}

	out := strings.TrimSpace(strings.Join(kept, "\n"))
	if out == "" {
		return "Compilation failed due to invalid include or syntax error."
	}
	return out
}

// sampleUIDRSSKb sums physical VmRSS across all live processes owned by uid via /proc.
func sampleUIDRSSKb(uid uint32) int64 {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return 0
	}
	uidStr := strconv.FormatUint(uint64(uid), 10)
	var totalKb int64
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if name[0] < '0' || name[0] > '9' {
			continue
		}
		data, err := os.ReadFile(filepath.Join("/proc", name, "status"))
		if err != nil {
			continue
		}
		var ownerMatch bool
		var vmRSSKb int64
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "Uid:") {
				fields := strings.Fields(line)
				if len(fields) >= 2 && (fields[1] == uidStr || (len(fields) >= 3 && fields[2] == uidStr)) {
					ownerMatch = true
				}
			} else if strings.HasPrefix(line, "VmRSS:") {
				fields := strings.Fields(line)
				if len(fields) >= 2 {
					if v, convErr := strconv.ParseInt(fields[1], 10, 64); convErr == nil {
						vmRSSKb = v
					}
				}
			}
		}
		if ownerMatch && vmRSSKb > 0 {
			totalKb += vmRSSKb
		}
	}
	return totalKb
}

func isOOMFailure(stderr string, exitCode int) bool {
	lower := strings.ToLower(stderr)
	for _, marker := range []string{
		"memoryerror",
		"outofmemoryerror",
		"std::bad_alloc",
		"javascript heap out of memory",
		"array buffer allocation failed",
		"err_memory_allocation_failed",
		"cannot allocate memory",
		"fatal process out of memory",
	} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return exitCode == 137 && stderr == ""
}

func runSubprocess(ctx context.Context, workDir string, uid, gid uint32, bin string, args ...string) (string, string, bool, int, error) {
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
			Uid: uid,
			Gid: gid,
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

type workerRunOutcome struct {
	results      []types.DebugCaseResult
	passed       int
	stdout       string
	stderr       string
	timedOut     bool
	memExceeded  bool
	peakMemoryKb int64
	exitCode     int
	err          error
}

func runJudgedWorker(
	ctx context.Context,
	workDir string,
	uid uint32,
	gid uint32,
	rssLimitKb int64,
	cases []types.DebugJudgeCase,
	bin string,
	args ...string,
) workerRunOutcome {
	stdoutBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStdoutBytes)
	stderrBuf := runnerparse.NewLimitedBuffer(runnerparse.MaxStderrBytes)

	inR, inW, err := os.Pipe()
	if err != nil {
		return workerRunOutcome{stderr: err.Error(), exitCode: -1, err: err}
	}
	protoR, protoW, err := os.Pipe()
	if err != nil {
		_ = inR.Close()
		_ = inW.Close()
		return workerRunOutcome{stderr: err.Error(), exitCode: -1, err: err}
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
			Uid: uid,
			Gid: gid,
		},
	}

	if err := cmd.Start(); err != nil {
		_ = inR.Close()
		_ = inW.Close()
		_ = protoR.Close()
		_ = protoW.Close()
		return workerRunOutcome{stderr: err.Error(), exitCode: -1, err: err}
	}

	// Close child ends in parent so EOF propagates cleanly on exit/crash.
	_ = inR.Close()
	_ = protoW.Close()

	waitDone := make(chan error, 1)
	go func() {
		waitDone <- cmd.Wait()
	}()

	var timedOut atomic.Bool
	var memExceeded atomic.Bool
	var peakKb atomic.Int64
	stopWatch := make(chan struct{})
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		rssTicker := time.NewTicker(15 * time.Millisecond)
		defer rssTicker.Stop()

		checkRSS := func() bool {
			rss := sampleUIDRSSKb(uid)
			if rss > peakKb.Load() {
				peakKb.Store(rss)
			}
			if rssLimitKb > 0 && rss > rssLimitKb {
				memExceeded.Store(true)
				if cmd.Process != nil {
					_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
				}
				return true
			}
			return false
		}

		for {
			select {
			case <-ctx.Done():
				timedOut.Store(true)
				if cmd.Process != nil {
					_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
				}
				return
			case <-rssTicker.C:
				if checkRSS() {
					return
				}
			case <-stopWatch:
				return
			}
		}
	}()

	scanner := bufio.NewScanner(protoR)
	scanner.Buffer(make([]byte, 4096), maxReplyLineBytes)

	results := make([]types.DebugCaseResult, 0, len(cases))
	passed := 0
	var protoErr error

	for _, tc := range cases {
		reqID := newCaseToken()
		reqBytes, mErr := json.Marshal(types.WorkerRequest{
			ID:     reqID,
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
		if reply.ID != reqID {
			protoErr = fmt.Errorf("tampered or out-of-order worker reply")
			break
		}

		if !reply.OK {
			errText := strings.TrimSpace(reply.Error)
			if isOOMFailure(errText, 0) {
				memExceeded.Store(true)
				protoErr = errors.New(errText)
				break
			}
			results = append(results, judge.BuildCaseResult(tc, false, "", errText))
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

	outErr := protoErr
	if outErr == nil {
		outErr = waitErr
	}
	return workerRunOutcome{
		results:      results,
		passed:       passed,
		stdout:       stdoutBuf.String(),
		stderr:       stderrBuf.String(),
		timedOut:     timedOut.Load(),
		memExceeded:  memExceeded.Load(),
		peakMemoryKb: peakKb.Load(),
		exitCode:     exitCode,
		err:          outErr,
	}
}

func safeBaseName(raw, fallback string) string {
	base := filepath.Base(strings.TrimSpace(raw))
	if base == "" || base == "." || base == ".." {
		return fallback
	}
	return base
}

func executeInSandbox(parentCtx context.Context, req types.RunnerExecuteRequest, slotIdx int) types.ExecuteResponse {
	start := time.Now()
	timeLimitSec, memoryLimitMb := normalizeLimits(req.TimeLimitSec, req.MemoryLimitMb)
	uid, gid := slotCredential(slotIdx)

	safeJobID := filepath.Base(req.JobID)
	jobDir := filepath.Join(runsBase, safeJobID)
	if err := os.MkdirAll(jobDir, 0o770); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	defer os.RemoveAll(jobDir)
	_ = os.Chown(jobDir, 0, int(gid))
	_ = os.Chmod(jobDir, 0o770)

	userFile := safeBaseName(req.UserFilename, defaultUserFilename(req.Language))
	workerFile := safeBaseName(req.WorkerFilename, defaultWorkerFilename(req.Language))
	if userFile == workerFile {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: "user and worker filenames must differ", ExecTimeMs: time.Since(start).Milliseconds()}
	}

	userPath := filepath.Join(jobDir, userFile)
	if err := os.WriteFile(userPath, []byte(req.UserSource), 0o640); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	_ = os.Chown(userPath, int(uid), int(gid))

	workerPath := filepath.Join(jobDir, workerFile)
	if err := os.WriteFile(workerPath, []byte(req.WorkerSource), 0o640); err != nil {
		return types.ExecuteResponse{Status: "RUNNER_ERROR", Stderr: err.Error(), ExecTimeMs: time.Since(start).Milliseconds()}
	}
	_ = os.Chown(workerPath, int(uid), int(gid))

	cpuLimit := fmt.Sprintf("%d:%d", timeLimitSec, timeLimitSec+1)
	compileTimeout := 6 * time.Second

	var outcome workerRunOutcome

	switch req.Language {
	case "python":
		asBytes := int64(memoryLimitMb+48) * 1024 * 1024
		rssLimitKb := int64(memoryLimitMb) * 1024
		ctx, cancel := context.WithTimeout(parentCtx, time.Duration(timeLimitSec)*time.Second+250*time.Millisecond)
		defer cancel()
		outcome = runJudgedWorker(
			ctx, jobDir, uid, gid, rssLimitKb, req.Cases,
			"prlimit", "--cpu="+cpuLimit, fmt.Sprintf("--as=%d", asBytes), "--fsize=16777216", "--nofile=64", "--nproc=24",
			"--", "python3", "-I", "-B", workerFile,
		)

	case "javascript":
		rssLimitKb := int64(memoryLimitMb) * 1024
		ctx, cancel := context.WithTimeout(parentCtx, time.Duration(timeLimitSec)*time.Second+250*time.Millisecond)
		defer cancel()
		outcome = runJudgedWorker(
			ctx, jobDir, uid, gid, rssLimitKb, req.Cases,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=64", "--nproc=24",
			"--", "node", fmt.Sprintf("--max-old-space-size=%d", memoryLimitMb), workerFile,
		)

	case "java":
		compCtx, compCancel := context.WithTimeout(parentCtx, compileTimeout)
		_, compErrOut, compTimedOut, compCode, compErr := runSubprocess(
			compCtx, jobDir, uid, gid,
			"prlimit", "--cpu=6:7", "--fsize=33554432", "--nofile=128", "--nproc=64",
			"--", "javac", "-J-Xmx128m", "-J-XX:ActiveProcessorCount=1", userFile, workerFile,
		)
		compCancel()
		if compTimedOut {
			return types.ExecuteResponse{
				Status:        "TLE",
				CompileError:  "Java compilation timed out",
				TimedOut:      true,
				ExecTimeMs:    time.Since(start).Milliseconds(),
				TimeLimitSec:  timeLimitSec,
				MemoryLimitMb: memoryLimitMb,
			}
		}
		if compErr != nil || compCode != 0 {
			cleanErr := sanitizeCompileError(compErrOut, jobDir, workerFile)
			return types.ExecuteResponse{
				Status:        "COMPILE_ERROR",
				CompileError:  cleanErr,
				Stderr:        cleanErr,
				ExecTimeMs:    time.Since(start).Milliseconds(),
				TimeLimitSec:  timeLimitSec,
				MemoryLimitMb: memoryLimitMb,
			}
		}

		workerClass := strings.TrimSuffix(workerFile, ".java")
		rssLimitKb := int64(memoryLimitMb+64) * 1024
		ctx, cancel := context.WithTimeout(parentCtx, time.Duration(timeLimitSec)*time.Second+500*time.Millisecond)
		defer cancel()
		outcome = runJudgedWorker(
			ctx, jobDir, uid, gid, rssLimitKb, req.Cases,
			"prlimit", "--cpu="+cpuLimit, "--fsize=16777216", "--nofile=128", "--nproc=64", "--stack=2097152",
			"--", "java",
			"--add-opens=java.base/java.io=ALL-UNNAMED",
			fmt.Sprintf("-Xmx%dm", memoryLimitMb),
			"-XX:MaxMetaspaceSize=64m",
			"-XX:ReservedCodeCacheSize=32m",
			"-XX:CompressedClassSpaceSize=32m",
			"-Xss512k",
			"-XX:ActiveProcessorCount=1",
			workerClass,
		)

	case "cpp":
		compCtx, compCancel := context.WithTimeout(parentCtx, compileTimeout)
		_, compErrOut, compTimedOut, compCode, compErr := runSubprocess(
			compCtx, jobDir, uid, gid,
			"prlimit", "--cpu=6:7", "--fsize=33554432", "--nofile=64", "--nproc=24",
			"--", "g++", "-O0", "-std=c++17", workerFile, "-o", "runner",
		)
		compCancel()
		if compTimedOut {
			return types.ExecuteResponse{
				Status:        "TLE",
				CompileError:  "C++ compilation timed out",
				TimedOut:      true,
				ExecTimeMs:    time.Since(start).Milliseconds(),
				TimeLimitSec:  timeLimitSec,
				MemoryLimitMb: memoryLimitMb,
			}
		}
		if compErr != nil || compCode != 0 {
			cleanErr := sanitizeCompileError(compErrOut, jobDir, workerFile)
			return types.ExecuteResponse{
				Status:        "COMPILE_ERROR",
				CompileError:  cleanErr,
				Stderr:        cleanErr,
				ExecTimeMs:    time.Since(start).Milliseconds(),
				TimeLimitSec:  timeLimitSec,
				MemoryLimitMb: memoryLimitMb,
			}
		}

		asBytes := int64(memoryLimitMb+48) * 1024 * 1024
		rssLimitKb := int64(memoryLimitMb) * 1024
		ctx, cancel := context.WithTimeout(parentCtx, time.Duration(timeLimitSec)*time.Second+250*time.Millisecond)
		defer cancel()
		outcome = runJudgedWorker(
			ctx, jobDir, uid, gid, rssLimitKb, req.Cases,
			"prlimit", "--cpu="+cpuLimit, fmt.Sprintf("--as=%d", asBytes), "--fsize=16777216", "--nofile=64", "--nproc=16",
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
	outStdout := strings.TrimSpace(outcome.stdout)
	if req.SuppressStdout {
		outStdout = ""
	}
	outStderr := strings.TrimSpace(outcome.stderr)

	if outcome.memExceeded || (len(outcome.results) != len(req.Cases) && isOOMFailure(outStderr, outcome.exitCode)) {
		return types.ExecuteResponse{
			Status:        "MEMORY_LIMIT_EXCEEDED",
			TotalCount:    len(req.Cases),
			Stdout:        outStdout,
			Stderr:        fmt.Sprintf("Memory Limit Exceeded (limit: %d MB)", memoryLimitMb),
			ExecTimeMs:    elapsed,
			PeakMemoryKb:  outcome.peakMemoryKb,
			TimeLimitSec:  timeLimitSec,
			MemoryLimitMb: memoryLimitMb,
		}
	}

	if outcome.timedOut {
		return types.ExecuteResponse{
			Status:        "TLE",
			TotalCount:    len(req.Cases),
			Stdout:        outStdout,
			Stderr:        fmt.Sprintf("Time Limit Exceeded (limit: %ds)", timeLimitSec),
			TimedOut:      true,
			ExecTimeMs:    elapsed,
			PeakMemoryKb:  outcome.peakMemoryKb,
			TimeLimitSec:  timeLimitSec,
			MemoryLimitMb: memoryLimitMb,
		}
	}

	if len(outcome.results) != len(req.Cases) {
		errMsg := outStderr
		if errMsg == "" && outcome.err != nil {
			errMsg = fmt.Sprintf("worker stopped before completing tests (exit %d: %v)", outcome.exitCode, outcome.err)
		}
		return types.ExecuteResponse{
			Status:        "RUNTIME_ERROR",
			TotalCount:    len(req.Cases),
			Stdout:        outStdout,
			Stderr:        errMsg,
			ExecTimeMs:    elapsed,
			PeakMemoryKb:  outcome.peakMemoryKb,
			TimeLimitSec:  timeLimitSec,
			MemoryLimitMb: memoryLimitMb,
		}
	}

	status := "WRONG_ANSWER"
	if outcome.passed == len(req.Cases) && len(req.Cases) > 0 {
		status = "ACCEPTED"
	}

	return types.ExecuteResponse{
		Status:        status,
		PassedCount:   outcome.passed,
		TotalCount:    len(req.Cases),
		Stdout:        outStdout,
		Stderr:        outStderr,
		ExecTimeMs:    elapsed,
		PeakMemoryKb:  outcome.peakMemoryKb,
		TimeLimitSec:  timeLimitSec,
		MemoryLimitMb: memoryLimitMb,
		TestCases:     outcome.results,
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

	if err := os.MkdirAll(runsBase, 0o711); err != nil {
		log.Fatalf("failed to create runs base dir: %v", err)
	}
	_ = os.Chown(runsBase, 0, 0)
	_ = os.Chmod(runsBase, 0o711)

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
	if maxConcurrent > sandboxUIDPool {
		maxConcurrent = sandboxUIDPool
	}
	slots := make(chan int, maxConcurrent)
	for i := 0; i < maxConcurrent; i++ {
		slots <- i
	}
	srv := &runnerServer{
		slots: slots,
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
		log.Printf("sandbox-runner listening on unix://%s (maxConcurrent=%d, uidPool=%d-%d)", sockPath, maxConcurrent, sandboxUIDBase, sandboxUIDBase+maxConcurrent-1)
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
