package runnerparse

import (
	"bytes"
	"encoding/json"
	"strings"
	"sync"

	"cosmodex/battle-arena/internal/types"
)

const (
	MaxStdoutBytes = 64 * 1024 // 64 KB
	MaxStderrBytes = 32 * 1024 // 32 KB
)

// LimitedBuffer captures up to Limit bytes without failing the writer, preventing OOM on output floods.
type LimitedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func NewLimitedBuffer(limit int) *LimitedBuffer {
	return &LimitedBuffer{limit: limit}
}

func (l *LimitedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	remaining := l.limit - l.buf.Len()
	if remaining > 0 {
		if len(p) <= remaining {
			l.buf.Write(p)
		} else {
			l.buf.Write(p[:remaining])
			l.truncated = true
		}
	} else if len(p) > 0 {
		l.truncated = true
	}
	return len(p), nil
}

func (l *LimitedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := l.buf.String()
	if l.truncated {
		out += "\n... [output truncated]"
	}
	return out
}

// ExtractVerdict scans stdout for "__CDX_<nonce>__:{...}", parses DebugVerdict, and strips the marker line from stdout.
func ExtractVerdict(stdout, nonce string) (string, *types.DebugVerdict, bool) {
	marker := "__CDX_" + nonce + "__:"
	lines := strings.Split(stdout, "\n")
	cleaned := make([]string, 0, len(lines))
	var parsed *types.DebugVerdict

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, marker) && parsed == nil {
			payload := strings.TrimPrefix(trimmed, marker)
			var v types.DebugVerdict
			if err := json.Unmarshal([]byte(payload), &v); err == nil && v.TotalCount > 0 {
				parsed = &v
				continue
			}
		}
		cleaned = append(cleaned, line)
	}

	cleanedStdout := strings.TrimSpace(strings.Join(cleaned, "\n"))
	return cleanedStdout, parsed, parsed != nil
}
