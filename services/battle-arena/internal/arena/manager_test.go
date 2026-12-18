package arena

import (
	"testing"
	"time"
)

func TestManagerRequeuesSurvivorWhenPeerDisconnectsDuringPairing(t *testing.T) {
	m := &Manager{
		queue: NewMatchmaker(),
		conns: map[string]*clientConn{
			"u1": {userID: "u1"},
			// u2 disconnected before provisionPair completed
		},
		rooms:     make(map[string]*DebugRoom),
		userRooms: make(map[string]string),
	}

	joinedAt := time.Now().Add(-15 * time.Second)
	pair := MatchedPair{
		Player1: QueueEntry{UserID: "u1", Username: "alpha", Elo: 1000, Language: "python", JoinedAt: joinedAt},
		Player2: QueueEntry{UserID: "u2", Username: "beta", Elo: 1000, Language: "python", JoinedAt: joinedAt},
		Language: "python",
	}

	m.provisionPair(pair)

	if len(m.rooms) != 0 {
		t.Fatalf("expected 0 dead rooms created when peer is offline, got %d", len(m.rooms))
	}
	if !m.queue.IsQueued("u1") {
		t.Fatalf("expected connected player u1 to be re-queued")
	}
	if m.queue.IsQueued("u2") {
		t.Fatalf("expected offline player u2 not to be re-queued")
	}
}
