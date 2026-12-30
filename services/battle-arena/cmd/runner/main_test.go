package main

import (
	"strings"
	"testing"
)

func TestSlotCredentialDistinctAndBounded(t *testing.T) {
	u0, g0 := slotCredential(0)
	u1, g1 := slotCredential(1)
	u8, _ := slotCredential(8)
	if u0 != 65001 || g0 != 65001 {
		t.Fatalf("expected slot 0 -> 65001, got %d:%d", u0, g0)
	}
	if u1 == u0 || u1 != 65002 || g1 != 65002 {
		t.Fatalf("expected distinct slot 1 -> 65002, got %d:%d", u1, g1)
	}
	if u8 != 65001 {
		t.Fatalf("expected wrap modulo pool size, got %d", u8)
	}
}

func TestNormalizeLimitsClampsBounds(t *testing.T) {
	ts, mb := normalizeLimits(0, 0)
	if ts != defaultTimeSec || mb != defaultMemMb {
		t.Fatalf("expected defaults (%d,%d), got (%d,%d)", defaultTimeSec, defaultMemMb, ts, mb)
	}

	ts, mb = normalizeLimits(99, 16)
	if ts != maxTimeSec || mb != minMemMb {
		t.Fatalf("expected clamped (%d,%d), got (%d,%d)", maxTimeSec, minMemMb, ts, mb)
	}

	ts, mb = normalizeLimits(5, 2048)
	if ts != 5 || mb != maxMemMb {
		t.Fatalf("expected clamped (%d,%d), got (%d,%d)", 5, maxMemMb, ts, mb)
	}
}

func TestSanitizeCompileErrorStripsWorkDirAndSensitivePaths(t *testing.T) {
	raw := `/tmp/runs/job-123/solution.cpp:4:10: fatal error: /etc/passwd: No such file or directory
#include </etc/passwd>
/tmp/runs/job-123/solution.cpp:9:5: error: 'x' was not declared in this scope
/tmp/runs/job-123/__cdx_worker.cpp:12:1: note: in expansion`

	got := sanitizeCompileError(raw, "/tmp/runs/job-123", "__cdx_worker.cpp")
	if strings.Contains(got, "/tmp/runs/") || strings.Contains(got, "/etc/passwd") || strings.Contains(got, "__cdx_worker") {
		t.Fatalf("expected sensitive paths stripped, got:\n%s", got)
	}
	if !strings.Contains(got, "solution.cpp:9:5: error: 'x' was not declared in this scope") {
		t.Fatalf("expected user error line preserved, got:\n%s", got)
	}
}

func TestIsOOMFailureDetectsRuntimeMarkers(t *testing.T) {
	if !isOOMFailure("MemoryError\n", 1) {
		t.Fatalf("expected Python MemoryError detected as OOM")
	}
	if !isOOMFailure("java.lang.OutOfMemoryError: Java heap space", 1) {
		t.Fatalf("expected Java OutOfMemoryError detected as OOM")
	}
	if !isOOMFailure("terminate called after throwing an instance of 'std::bad_alloc'", 134) {
		t.Fatalf("expected C++ bad_alloc detected as OOM")
	}
	if isOOMFailure("KeyError: 'save10'", 1) {
		t.Fatalf("did not expect normal runtime error to be flagged as OOM")
	}
}
