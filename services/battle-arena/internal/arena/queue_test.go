package arena

import (
	"testing"
	"time"
)

func TestMatchmakerLanguageEventAndEloWidening(t *testing.T) {
	now := time.Unix(1700000000, 0)
	mm := NewMatchmaker()

	// Python + Java should not pair.
	mm.Join(QueueEntry{UserID: "u1", Username: "p1", Elo: 1000, Language: "python", JoinedAt: now})
	mm.Join(QueueEntry{UserID: "u2", Username: "p2", Elo: 1000, Language: "java", JoinedAt: now})
	if pairs := mm.MatchSweep(now); len(pairs) != 0 {
		t.Fatalf("expected 0 pairs for mismatched languages, got %d", len(pairs))
	}

	// Same event isolation: u3 in event A must NOT match u1 in Global Arena.
	mm.Join(QueueEntry{UserID: "u3", Username: "p3", Elo: 1000, Language: "any", EventID: "11111111-1111-1111-1111-111111111111", JoinedAt: now})
	if pairs := mm.MatchSweep(now); len(pairs) != 0 {
		t.Fatalf("expected 0 cross-event pairs, got %d", len(pairs))
	}

	// Wide ELO gap blocked initially (< 10s), allowed after 26s.
	mm.Join(QueueEntry{UserID: "u4", Username: "p4", Elo: 1500, Language: "any", JoinedAt: now})
	if pairs := mm.MatchSweep(now.Add(5 * time.Second)); len(pairs) != 0 {
		t.Fatalf("expected wide ELO pair blocked at 5s")
	}
	pairs := mm.MatchSweep(now.Add(26 * time.Second))
	if len(pairs) != 1 {
		t.Fatalf("expected 1 pair after 26s ELO widening, got %d", len(pairs))
	}
	if pairs[0].Language != "python" {
		t.Fatalf("expected resolved language python, got %s", pairs[0].Language)
	}
}
