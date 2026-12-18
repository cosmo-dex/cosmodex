package arena

import (
	"context"
	"sync"
	"testing"
	"time"

	"cosmodex/battle-arena/internal/db"
	"cosmodex/battle-arena/internal/types"
)

type fakeExecutor struct {
	mu      sync.Mutex
	handler func(req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error)
}

func (f *fakeExecutor) Execute(_ context.Context, req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error) {
	f.mu.Lock()
	fn := f.handler
	f.mu.Unlock()
	return fn(req)
}

type fakeStore struct {
	mu          sync.Mutex
	created     []db.MatchCreateParams
	submissions []db.SubmissionCreateParams
	settled     []db.MatchSettleParams
}

func (s *fakeStore) CreateMatch(_ context.Context, p db.MatchCreateParams) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.created = append(s.created, p)
	return nil
}

func (s *fakeStore) RecordSubmission(_ context.Context, p db.SubmissionCreateParams) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.submissions = append(s.submissions, p)
	return nil
}

func (s *fakeStore) SettleMatch(_ context.Context, p db.MatchSettleParams) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settled = append(s.settled, p)
	return true, nil
}

type fakeSink struct {
	mu     sync.Mutex
	events map[string][]types.WSMessage
	drafts map[string]string
	closed int
}

func newFakeSink() *fakeSink {
	return &fakeSink{
		events: make(map[string][]types.WSMessage),
		drafts: make(map[string]string),
	}
}

func (s *fakeSink) SendToUser(userID string, event string, data any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events[userID] = append(s.events[userID], types.WSMessage{Event: event, Data: data})
}

func (s *fakeSink) SaveDraft(_ context.Context, roomID, userID, code string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.drafts[roomID+":"+userID] = code
}

func (s *fakeSink) LoadDraft(_ context.Context, roomID, userID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.drafts[roomID+":"+userID]
}

func (s *fakeSink) ClearDrafts(_ context.Context, roomID string, userIDs ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, uid := range userIDs {
		delete(s.drafts, roomID+":"+uid)
	}
}

func (s *fakeSink) OnRoomClosed(_ string, _ ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed++
}

func (s *fakeSink) hasEvent(userID, event string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, m := range s.events[userID] {
		if m.Event == event {
			return true
		}
	}
	return false
}

func testProblem() *types.ProblemRecord {
	py := "python"
	return &types.ProblemRecord{
		ID:         "00000000-0000-0000-0000-000000000001",
		Language:   &py,
		BasePoints: 150,
		StarterCodes: map[string]string{
			"python": "def f(): return 1",
		},
		SanitizedDebug: &types.SanitizedDebugConfig{
			BaselinePassed: 2,
			BugCount:       4,
		},
		DebugConfig: &types.DebugProblemConfig{
			BaselinePassed: 2,
			BugCount:       4,
		},
	}
}

func TestDebugRoomEliminationAndImmediateSolve(t *testing.T) {
	exec := &fakeExecutor{
		handler: func(req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error) {
			if req.Code == "fixed" {
				return &types.ExecuteResponse{Status: "ACCEPTED", PassedCount: 8, TotalCount: 8}, 0, nil
			}
			return &types.ExecuteResponse{Status: "WRONG_ANSWER", PassedCount: 3, TotalCount: 8}, 0, nil
		},
	}
	store := &fakeStore{}
	sink := newFakeSink()

	room := NewDebugRoom(RoomInitParams{
		RoomID:  "11111111-1111-1111-1111-111111111111",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1", Username: "a", Elo: 1000}, Player2: QueueEntry{UserID: "u2", Username: "b", Elo: 1000}, Language: "python"},
		Problem: testProblem(),
		Timing:  RoomTiming{ReadyTimeout: time.Second, MatchDuration: 30 * time.Second, DisconnectGrace: 500 * time.Millisecond, SyncInterval: 5 * time.Second},
		Exec:    exec,
		Store:   store,
		Sink:    sink,
	})

	room.MarkReady("u1")
	room.MarkReady("u2")
	if !sink.hasEvent("u1", "match_start") || !sink.hasEvent("u2", "match_start") {
		t.Fatalf("expected match_start for both players")
	}

	// Duplicate submit must not double deduct lives.
	room.HandleSubmit(context.Background(), "u1", "bad-0")
	room.HandleSubmit(context.Background(), "u1", "bad-0")
	room.mu.Lock()
	livesAfterDup := room.Players["u1"].Lives
	room.mu.Unlock()
	if livesAfterDup != 4 {
		t.Fatalf("expected 4 lives after duplicate submit ignore, got %d", livesAfterDup)
	}

	// Remaining 4 wrong attempts eliminate u1 -> u2 wins.
	room.HandleSubmit(context.Background(), "u1", "bad-1")
	room.HandleSubmit(context.Background(), "u1", "bad-2")
	room.HandleSubmit(context.Background(), "u1", "bad-3")
	room.HandleSubmit(context.Background(), "u1", "bad-4")

	store.mu.Lock()
	settledCount := len(store.settled)
	var winner string
	if settledCount == 1 && store.settled[0].WinnerID != nil {
		winner = *store.settled[0].WinnerID
	}
	store.mu.Unlock()
	if settledCount != 1 || winner != "u2" {
		t.Fatalf("expected settlement for u2 on u1 elimination, got count=%d winner=%s", settledCount, winner)
	}

	// Second room: immediate solve win + reconnect grace cancellation.
	store2 := &fakeStore{}
	sink2 := newFakeSink()
	room2 := NewDebugRoom(RoomInitParams{
		RoomID:  "22222222-2222-2222-2222-222222222222",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1", Username: "a", Elo: 1000}, Player2: QueueEntry{UserID: "u2", Username: "b", Elo: 1000}, Language: "python"},
		Problem: testProblem(),
		Timing:  RoomTiming{ReadyTimeout: time.Second, MatchDuration: 30 * time.Second, DisconnectGrace: 80 * time.Millisecond, SyncInterval: 5 * time.Second},
		Exec:    exec,
		Store:   store2,
		Sink:    sink2,
	})
	room2.MarkReady("u1")
	room2.MarkReady("u2")
	room2.HandleDisconnect("u1")
	time.Sleep(20 * time.Millisecond)
	room2.JoinRoom("u1") // Reconnect before 80ms grace timer.
	time.Sleep(100 * time.Millisecond)
	store2.mu.Lock()
	premature := len(store2.settled)
	store2.mu.Unlock()
	if premature != 0 {
		t.Fatalf("expected disconnect grace cancelled on reconnect, got %d settlements", premature)
	}

	room2.HandleSubmit(context.Background(), "u1", "fixed")
	store2.mu.Lock()
	settled2 := len(store2.settled)
	var winner2 string
	if settled2 == 1 && store2.settled[0].WinnerID != nil {
		winner2 = *store2.settled[0].WinnerID
	}
	store2.mu.Unlock()
	if settled2 != 1 || winner2 != "u1" {
		t.Fatalf("expected immediate solve win for u1, got count=%d winner=%s", settled2, winner2)
	}
}

func TestDebugRoomTimeoutTieBreakers(t *testing.T) {
	// Zero-fix timeout must end as unrated Draw (WinnerID == nil).
	exec := &fakeExecutor{
		handler: func(req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error) {
			return &types.ExecuteResponse{Status: "WRONG_ANSWER", PassedCount: 2, TotalCount: 8}, 0, nil
		},
	}
	store := &fakeStore{}
	sink := newFakeSink()
	r := NewDebugRoom(RoomInitParams{
		RoomID:  "33333333-3333-3333-3333-333333333333",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1", Username: "a", Elo: 1000}, Player2: QueueEntry{UserID: "u2", Username: "b", Elo: 1000}, Language: "python"},
		Problem: testProblem(),
		Timing:  RoomTiming{ReadyTimeout: time.Second, MatchDuration: 80 * time.Millisecond, DisconnectGrace: time.Second, SyncInterval: time.Second},
		Exec:    exec,
		Store:   store,
		Sink:    sink,
	})
	r.MarkReady("u1")
	r.MarkReady("u2")
	// Baseline-only submit -> FixesCount == 0
	r.HandleSubmit(context.Background(), "u1", "baseline")
	time.Sleep(150 * time.Millisecond)

	store.mu.Lock()
	if len(store.settled) != 1 || store.settled[0].WinnerID != nil || store.settled[0].UpdateStats {
		t.Fatalf("expected unrated draw on 0-fix timeout, got %+v", store.settled)
	}
	store.mu.Unlock()

	// Tie-breaker order directly verified on equal fixes > 0: lives then earliest BestPassedAt.
	t1, t2 := 40, 20
	r2 := NewDebugRoom(RoomInitParams{
		RoomID:  "44444444-4444-4444-4444-444444444444",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1"}, Player2: QueueEntry{UserID: "u2"}, Language: "python"},
		Problem: testProblem(),
		Sink:    newFakeSink(),
	})
	r2.ReadyTimer.Stop()
	r2.mu.Lock()
	r2.Players["u1"].FixesCount = 2
	r2.Players["u2"].FixesCount = 2
	r2.Players["u1"].Lives = 4
	r2.Players["u2"].Lives = 3
	if w := r2.computeTimeoutWinnerLocked(); w == nil || *w != "u1" {
		t.Fatalf("expected u1 win on higher lives, got %v", w)
	}
	r2.Players["u2"].Lives = 4
	r2.Players["u1"].BestPassedAt = &t1
	r2.Players["u2"].BestPassedAt = &t2
	if w := r2.computeTimeoutWinnerLocked(); w == nil || *w != "u2" {
		t.Fatalf("expected u2 win on earlier BestPassedAt, got %v", w)
	}
	r2.mu.Unlock()
}

func TestDebugRoomMutualDisconnectSettlesAbandoned(t *testing.T) {
	store := &fakeStore{}
	sink := newFakeSink()
	room := NewDebugRoom(RoomInitParams{
		RoomID:  "55555555-5555-5555-5555-555555555555",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1", Username: "a", Elo: 1000}, Player2: QueueEntry{UserID: "u2", Username: "b", Elo: 1000}, Language: "python"},
		Problem: testProblem(),
		Timing:  RoomTiming{ReadyTimeout: time.Second, MatchDuration: 10 * time.Second, DisconnectGrace: 60 * time.Millisecond, SyncInterval: time.Second},
		Exec:    &fakeExecutor{},
		Store:   store,
		Sink:    sink,
	})

	room.MarkReady("u1")
	room.MarkReady("u2")
	room.HandleDisconnect("u1")
	room.HandleDisconnect("u2")

	time.Sleep(150 * time.Millisecond)

	store.mu.Lock()
	defer store.mu.Unlock()
	if len(store.settled) != 1 {
		t.Fatalf("expected 1 abandoned settlement, got %d", len(store.settled))
	}
	if store.settled[0].WinnerID != nil || store.settled[0].UpdateStats {
		t.Fatalf("expected unrated nil winner for mutual disconnect, got %+v", store.settled[0])
	}
}

func TestDebugRoomTimeoutPartialFixesAndRatedDraw(t *testing.T) {
	// Partial fixes > opponent fixes wins on timeout; equal fixes+lives+time settles rated draw (+25 XP each).
	exec := &fakeExecutor{
		handler: func(req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error) {
			if req.Code == "partial_fix" {
				return &types.ExecuteResponse{Status: "WRONG_ANSWER", PassedCount: 5, TotalCount: 8}, 0, nil
			}
			return &types.ExecuteResponse{Status: "WRONG_ANSWER", PassedCount: 3, TotalCount: 8}, 0, nil
		},
	}
	store := &fakeStore{}
	sink := newFakeSink()
	r := NewDebugRoom(RoomInitParams{
		RoomID:  "66666666-6666-6666-6666-666666666666",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1", Username: "a", Elo: 1000}, Player2: QueueEntry{UserID: "u2", Username: "b", Elo: 1000}, Language: "python"},
		Problem: testProblem(),
		Timing:  RoomTiming{ReadyTimeout: time.Second, MatchDuration: 90 * time.Millisecond, DisconnectGrace: time.Second, SyncInterval: time.Second},
		Exec:    exec,
		Store:   store,
		Sink:    sink,
	})
	r.MarkReady("u1")
	r.MarkReady("u2")
	r.HandleSubmit(context.Background(), "u1", "partial_fix")
	r.HandleSubmit(context.Background(), "u2", "smaller_fix")
	time.Sleep(160 * time.Millisecond)

	store.mu.Lock()
	if len(store.settled) != 1 || store.settled[0].WinnerID == nil || *store.settled[0].WinnerID != "u1" || !store.settled[0].UpdateStats {
		t.Fatalf("expected u1 timeout tie-breaker win on higher fixes (5 vs 3), got %+v", store.settled)
	}
	store.mu.Unlock()

	storeDraw := &fakeStore{}
	sinkDraw := newFakeSink()
	rDraw := NewDebugRoom(RoomInitParams{
		RoomID:  "77777777-7777-7777-7777-777777777777",
		Pair:    MatchedPair{Player1: QueueEntry{UserID: "u1", Username: "a", Elo: 1000}, Player2: QueueEntry{UserID: "u2", Username: "b", Elo: 1000}, Language: "python"},
		Problem: testProblem(),
		Timing:  RoomTiming{ReadyTimeout: time.Second, MatchDuration: 90 * time.Millisecond, DisconnectGrace: time.Second, SyncInterval: time.Second},
		Exec:    exec,
		Store:   storeDraw,
		Sink:    sinkDraw,
	})
	rDraw.MarkReady("u1")
	rDraw.MarkReady("u2")
	rDraw.HandleSubmit(context.Background(), "u1", "smaller_fix")
	rDraw.HandleSubmit(context.Background(), "u2", "smaller_fix")
	time.Sleep(160 * time.Millisecond)

	storeDraw.mu.Lock()
	defer storeDraw.mu.Unlock()
	if len(storeDraw.settled) != 1 || storeDraw.settled[0].WinnerID != nil || !storeDraw.settled[0].UpdateStats {
		t.Fatalf("expected rated draw when fixes/lives/time tie, got %+v", storeDraw.settled)
	}
	if storeDraw.settled[0].XPUpdates["u1"].Awarded != 25 || storeDraw.settled[0].XPUpdates["u2"].Awarded != 25 {
		t.Fatalf("expected +25 XP each on rated draw, got %+v", storeDraw.settled[0].XPUpdates)
	}
}
