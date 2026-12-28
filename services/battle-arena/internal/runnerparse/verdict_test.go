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
