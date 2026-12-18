package runnerparse

import (
	"strings"
	"testing"
)

func TestLimitedBufferTruncatesCleanly(t *testing.T) {
	lb := NewLimitedBuffer(10)
	n, err := lb.Write([]byte("123456789012345"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if n != 15 {
		t.Fatalf("expected Write to report all 15 bytes consumed, got %d", n)
	}
	got := lb.String()
	if !strings.HasPrefix(got, "1234567890") || !strings.Contains(got, "[output truncated]") {
		t.Fatalf("unexpected truncated output: %q", got)
	}
}

func TestExtractVerdictStripsMarkerAndRejectsWrongNonce(t *testing.T) {
	stdout := "debug print line 1\n__CDX_fake__:{\"passedCount\":8,\"totalCount\":8}\n__CDX_real123__:{\"passedCount\":2,\"totalCount\":8,\"cases\":[{\"index\":1,\"name\":\"t1\",\"passed\":true,\"isPublic\":true}]}"
	cleaned, verdict, ok := ExtractVerdict(stdout, "real123")
	if !ok || verdict == nil {
		t.Fatalf("expected verdict to parse")
	}
	if verdict.PassedCount != 2 || verdict.TotalCount != 8 {
		t.Fatalf("unexpected counts: %+v", verdict)
	}
	if strings.Contains(cleaned, "real123") {
		t.Fatalf("expected real nonce marker line to be stripped, got %q", cleaned)
	}
	if !strings.Contains(cleaned, "debug print line 1") {
		t.Fatalf("expected user debug print preserved, got %q", cleaned)
	}
}
