package arena

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math"
	"strings"
	"sync"
	"time"

	"cosmodex/battle-arena/internal/db"
	"cosmodex/battle-arena/internal/elo"
	dbgexec "cosmodex/battle-arena/internal/exec"
	"cosmodex/battle-arena/internal/types"
	"github.com/redis/go-redis/v9"
)

const (
	DefaultMaxLives          = 5
	DefaultReadyTimeout      = 25 * time.Second
	DefaultMatchDuration     = 600 * time.Second
	DefaultDisconnectGrace   = 20 * time.Second
	DefaultStateSyncInterval = 10 * time.Second
)

type DebugExecutor interface {
	Execute(ctx context.Context, req types.DebugExecuteHTTPRequest) (*types.ExecuteResponse, int64, error)
}

type RoomMatchStore interface {
	CreateMatch(ctx context.Context, p db.MatchCreateParams) error
	RecordSubmission(ctx context.Context, p db.SubmissionCreateParams) error
	SettleMatch(ctx context.Context, p db.MatchSettleParams) (bool, error)
}

type RoomEventSink interface {
	SendToUser(userID string, event string, data any)
	SaveDraft(ctx context.Context, roomID, userID, code string)
	LoadDraft(ctx context.Context, roomID, userID string) string
	ClearDrafts(ctx context.Context, roomID string, userIDs ...string)
	OnRoomClosed(roomID string, userIDs ...string)
}

type RoomTiming struct {
	ReadyTimeout    time.Duration
	MatchDuration   time.Duration
	DisconnectGrace time.Duration
	SyncInterval    time.Duration
}

type PlayerMatchState struct {
	UserID         string
	Username       string
	Avatar         *string
	InitialElo     int
	Status         string // "READY_WAIT" | "CODING" | "DONE" | "ELIMINATED"
	Lives          int
	Points         int
	Submissions    int
	BestPassed     int
	TotalCases     int
	FixesCount     int
	BestPassedAt   *int
	Solved         bool
	SolvedAtSec    *int
	CurrentDraft   string
	LastSubmitHash string
	Submitting     bool
}

type DebugRoom struct {
	ID             string
	EventID        *string
	ProblemID      string
	VariantID      *string
	Language       string
	BasePoints     int
	BaselinePassed int
	BugCount       int
	StarterCode    string
	TotalCases     int

	Timing RoomTiming
	Exec   DebugExecutor
	Store  RoomMatchStore
	Sink   RoomEventSink
	Redis  *redis.Client

	mu           sync.Mutex
	Phase        string // "MATCH_FOUND" | "ACTIVE" | "ENDED"
	Closed       bool
	ReadyUsers   map[string]bool
	Players      map[string]*PlayerMatchState
	PlayerOrder  [2]string
	StartedAt    time.Time
	Deadline     time.Time
	ReadyTimer   *time.Timer
	GraceTimers  map[string]*time.Timer
	StopActiveCh chan struct{}
}

type RoomInitParams struct {
	RoomID  string
	Pair    MatchedPair
	Problem *types.ProblemRecord
	Timing  RoomTiming
	Exec    DebugExecutor
	Store   RoomMatchStore
	Sink    RoomEventSink
	Redis   *redis.Client
}

func NewDebugRoom(p RoomInitParams) *DebugRoom {
	timing := p.Timing
	if timing.ReadyTimeout <= 0 {
		timing.ReadyTimeout = DefaultReadyTimeout
	}
	if timing.MatchDuration <= 0 {
		timing.MatchDuration = DefaultMatchDuration
	}
	if timing.DisconnectGrace <= 0 {
		timing.DisconnectGrace = DefaultDisconnectGrace
	}
	if timing.SyncInterval <= 0 {
		timing.SyncInterval = DefaultStateSyncInterval
	}

	var evPtr *string
	if strings.TrimSpace(p.Pair.EventID) != "" {
		ev := strings.TrimSpace(p.Pair.EventID)
		evPtr = &ev
	}

	lang := p.Pair.Language
	if p.Problem.Language != nil && *p.Problem.Language != "" {
		lang = *p.Problem.Language
	}
	starter := p.Problem.StarterCodes[lang]
	baseline := 0
	bugCount := 0
	if p.Problem.DebugConfig != nil {
		baseline = p.Problem.DebugConfig.BaselinePassed
		bugCount = p.Problem.DebugConfig.BugCount
	}

	var varPtr *string
	if strings.TrimSpace(p.Problem.VariantID) != "" {
		vid := strings.TrimSpace(p.Problem.VariantID)
		varPtr = &vid
	}

	r := &DebugRoom{
		ID:             p.RoomID,
		EventID:        evPtr,
		ProblemID:      p.Problem.ID,
		VariantID:      varPtr,
		Language:       lang,
		BasePoints:     p.Problem.BasePoints,
		BaselinePassed: baseline,
		BugCount:       bugCount,
		StarterCode:    starter,
		TotalCases:     p.Problem.TotalTestCount,
		Timing:         timing,
		Exec:           p.Exec,
		Store:          p.Store,
		Sink:           p.Sink,
		Redis:          p.Redis,
		Phase:          "MATCH_FOUND",
		ReadyUsers:     make(map[string]bool),
		GraceTimers:    make(map[string]*time.Timer),
		PlayerOrder:    [2]string{p.Pair.Player1.UserID, p.Pair.Player2.UserID},
		Players: map[string]*PlayerMatchState{
			p.Pair.Player1.UserID: {
				UserID:       p.Pair.Player1.UserID,
				Username:     p.Pair.Player1.Username,
				Avatar:       p.Pair.Player1.Avatar,
				InitialElo:   p.Pair.Player1.Elo,
				Status:       "READY_WAIT",
				Lives:        DefaultMaxLives,
				CurrentDraft: starter,
			},
			p.Pair.Player2.UserID: {
				UserID:       p.Pair.Player2.UserID,
				Username:     p.Pair.Player2.Username,
				Avatar:       p.Pair.Player2.Avatar,
				InitialElo:   p.Pair.Player2.Elo,
				Status:       "READY_WAIT",
				Lives:        DefaultMaxLives,
				CurrentDraft: starter,
			},
		},
	}

	r.ReadyTimer = time.AfterFunc(timing.ReadyTimeout, func() {
		r.CancelReadyWait("", "ready_timeout")
	})

	return r
}

func (r *DebugRoom) HasPlayer(userID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.Players[userID]
	return ok
}

func (r *DebugRoom) opponentOfLocked(userID string) string {
	if r.PlayerOrder[0] == userID {
		return r.PlayerOrder[1]
	}
	return r.PlayerOrder[0]
}

func (r *DebugRoom) remainingSecLocked(now time.Time) int {
	if r.Phase != "ACTIVE" || r.Deadline.IsZero() {
		return int(r.Timing.MatchDuration.Seconds())
	}
	rem := int(math.Ceil(r.Deadline.Sub(now).Seconds()))
	if rem < 0 {
		return 0
	}
	return rem
}

func (r *DebugRoom) buildStateForUserLocked(recipientID string, now time.Time) types.RoomStateUpdateEvent {
	playersMap := make(map[string]types.RoomPlayerState, 2)
	for _, uid := range r.PlayerOrder {
		ps := r.Players[uid]
		draft := ""
		if uid == recipientID {
			draft = ps.CurrentDraft
		}
		playersMap[uid] = types.RoomPlayerState{
			Username:         ps.Username,
			CurrentStage:     1,
			Status:           ps.Status,
			Lives:            ps.Lives,
			Points:           ps.Points,
			SubmissionsCount: ps.Submissions,
			BestPassed:       ps.BestPassed,
			BestPassedTotal:  r.TotalCases,
			FixesCount:       ps.FixesCount,
			BaselinePassed:   r.BaselinePassed,
			Solved:           ps.Solved,
			SolvedElapsedSec: ps.SolvedAtSec,
			CurrentDraft:     draft,
		}
	}

	return types.RoomStateUpdateEvent{
		RoomID:             r.ID,
		Mode:               "debug",
		Language:           r.Language,
		Status:             r.Phase,
		CurrentStage:       1,
		StageTimeRemaining: r.remainingSecLocked(now),
		Problems:           []string{r.ProblemID},
		PlayerIDs:          []string{r.PlayerOrder[0], r.PlayerOrder[1]},
		Players:            playersMap,
	}
}

func (r *DebugRoom) broadcastRoomStateLocked(now time.Time) {
	for _, uid := range r.PlayerOrder {
		state := r.buildStateForUserLocked(uid, now)
		r.Sink.SendToUser(uid, "room_state_update", state)
	}
}

func (r *DebugRoom) stopTimersLocked() {
	if r.ReadyTimer != nil {
		r.ReadyTimer.Stop()
		r.ReadyTimer = nil
	}
	for uid, t := range r.GraceTimers {
		if t != nil {
			t.Stop()
		}
		delete(r.GraceTimers, uid)
	}
	if r.StopActiveCh != nil {
		select {
		case <-r.StopActiveCh:
		default:
			close(r.StopActiveCh)
		}
	}
}

func (r *DebugRoom) MarkReady(userID string) {
	r.mu.Lock()
	if r.Closed || r.Phase != "MATCH_FOUND" {
		r.mu.Unlock()
		return
	}
	if _, ok := r.Players[userID]; !ok {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "not a participant in this match"})
		return
	}

	r.ReadyUsers[userID] = true
	readyIDs := make([]string, 0, len(r.ReadyUsers))
	for uid := range r.ReadyUsers {
		readyIDs = append(readyIDs, uid)
	}
	allReady := len(r.ReadyUsers) == 2

	if !allReady {
		r.mu.Unlock()
		for _, uid := range r.PlayerOrder {
			r.Sink.SendToUser(uid, "player_ready_update", types.PlayerReadyUpdateEvent{
				RoomID:       r.ID,
				ReadyUserIDs: readyIDs,
				AllReady:     false,
			})
		}
		return
	}

	if r.ReadyTimer != nil {
		r.ReadyTimer.Stop()
		r.ReadyTimer = nil
	}

	// Transition atomically to ACTIVE once both players are ready.
	r.Phase = "ACTIVE"
	now := time.Now()
	r.StartedAt = now
	r.Deadline = now.Add(r.Timing.MatchDuration)
	r.StopActiveCh = make(chan struct{})
	for _, uid := range r.PlayerOrder {
		r.Players[uid].Status = "CODING"
	}
	p1, p2 := r.PlayerOrder[0], r.PlayerOrder[1]
	r.mu.Unlock()

	if r.Store != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err := r.Store.CreateMatch(ctx, db.MatchCreateParams{
			MatchID:   r.ID,
			EventID:   r.EventID,
			ProblemID: r.ProblemID,
			VariantID: r.VariantID,
			Language:  r.Language,
			Player1ID: p1,
			Player2ID: p2,
			Metadata: map[string]any{
				"mode":           "debug",
				"baselinePassed": r.BaselinePassed,
				"bugCount":       r.BugCount,
			},
		})
		cancel()
		if err != nil {
			log.Printf("[room %s] CreateMatch failed: %v", r.ID, err)
			r.forceCancelAfterStart("internal_error")
			return
		}
	}

	for _, uid := range []string{p1, p2} {
		r.Sink.SendToUser(uid, "player_ready_update", types.PlayerReadyUpdateEvent{
			RoomID:       r.ID,
			ReadyUserIDs: readyIDs,
			AllReady:     true,
		})
		r.Sink.SendToUser(uid, "match_start", types.MatchStartEvent{
			RoomID:    r.ID,
			Mode:      "debug",
			Language:  r.Language,
			ProblemID: r.ProblemID,
		})
	}
	log.Printf("[room %s] match_start mode=debug lang=%s problem=%s p1=%s p2=%s", r.ID, r.Language, r.ProblemID, p1, p2)

	r.mu.Lock()
	if !r.Closed {
		r.broadcastRoomStateLocked(time.Now())
		stopCh := r.StopActiveCh
		r.mu.Unlock()
		go r.runActiveLoop(stopCh)
		return
	}
	r.mu.Unlock()
}

func (r *DebugRoom) forceCancelAfterStart(reason string) {
	r.mu.Lock()
	if r.Closed {
		r.mu.Unlock()
		return
	}
	r.Closed = true
	r.Phase = "ENDED"
	r.stopTimersLocked()
	p1, p2 := r.PlayerOrder[0], r.PlayerOrder[1]
	r.mu.Unlock()

	for _, uid := range []string{p1, p2} {
		r.Sink.SendToUser(uid, "match_cancelled", types.MatchCancelledEvent{
			RoomID: r.ID,
			Reason: reason,
		})
	}
	r.Sink.OnRoomClosed(r.ID, p1, p2)
}

func (r *DebugRoom) CancelReadyWait(byUserID string, reason string) {
	r.mu.Lock()
	if r.Closed || r.Phase != "MATCH_FOUND" {
		r.mu.Unlock()
		return
	}
	r.Closed = true
	r.Phase = "ENDED"
	r.stopTimersLocked()
	p1, p2 := r.PlayerOrder[0], r.PlayerOrder[1]
	r.mu.Unlock()

	for _, uid := range []string{p1, p2} {
		r.Sink.SendToUser(uid, "match_cancelled", types.MatchCancelledEvent{
			RoomID:      r.ID,
			CancelledBy: byUserID,
			Reason:      reason,
		})
	}
	log.Printf("[room %s] match_cancelled reason=%s by=%s", r.ID, reason, byUserID)
	r.Sink.OnRoomClosed(r.ID, p1, p2)
}

func (r *DebugRoom) JoinRoom(userID string) {
	r.mu.Lock()
	ps, ok := r.Players[userID]
	if !ok {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "not a participant in this match"})
		return
	}
	if r.Closed {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "room does not exist or has expired"})
		return
	}

	if timer, exists := r.GraceTimers[userID]; exists {
		if timer != nil {
			timer.Stop()
		}
		delete(r.GraceTimers, userID)
	}

	if r.Phase == "MATCH_FOUND" {
		readyIDs := make([]string, 0, len(r.ReadyUsers))
		for uid := range r.ReadyUsers {
			readyIDs = append(readyIDs, uid)
		}
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "player_ready_update", types.PlayerReadyUpdateEvent{
			RoomID:       r.ID,
			ReadyUserIDs: readyIDs,
			AllReady:     false,
		})
		return
	}

	currentDraft := ps.CurrentDraft
	r.mu.Unlock()

	if currentDraft == r.StarterCode || strings.TrimSpace(currentDraft) == "" {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		restored := r.Sink.LoadDraft(ctx, r.ID, userID)
		cancel()
		if restored != "" {
			r.mu.Lock()
			if !r.Closed && r.Players[userID] != nil {
				r.Players[userID].CurrentDraft = restored
			}
			r.mu.Unlock()
		}
	}

	r.mu.Lock()
	if !r.Closed && r.Phase == "ACTIVE" {
		state := r.buildStateForUserLocked(userID, time.Now())
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "room_state_update", state)
		return
	}
	r.mu.Unlock()
}

func (r *DebugRoom) AutoSaveDraft(userID, code string) {
	if len(code) > 65536 {
		return
	}
	r.mu.Lock()
	if r.Closed || r.Phase != "ACTIVE" {
		r.mu.Unlock()
		return
	}
	ps := r.Players[userID]
	if ps == nil || ps.Status == "ELIMINATED" {
		r.mu.Unlock()
		return
	}
	ps.CurrentDraft = code
	r.mu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		r.Sink.SaveDraft(ctx, r.ID, userID, code)
	}()
}

func (r *DebugRoom) HandleRun(ctx context.Context, userID, code string) {
	r.mu.Lock()
	if r.Closed || r.Phase != "ACTIVE" {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "match is not active"})
		return
	}
	ps := r.Players[userID]
	if ps == nil {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "not a participant in this match"})
		return
	}
	if ps.Lives <= 0 || ps.Status == "ELIMINATED" {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "run_result", types.RunResultEvent{
			Status: "ERROR",
			Stderr: "You have been eliminated from this match.",
		})
		return
	}
	problemID := r.ProblemID
	lang := r.Language
	r.mu.Unlock()

	resp, retryAfter, err := r.Exec.Execute(ctx, types.DebugExecuteHTTPRequest{
		ProblemID: problemID,
		Language:  lang,
		UserID:    userID,
		Mode:      "run",
		Code:      code,
	})
	if err != nil {
		switch {
		case errors.Is(err, dbgexec.ErrCooldownActive):
			r.Sink.SendToUser(userID, "run_result", types.RunResultEvent{
				Status:        "COOLDOWN",
				Stderr:        fmt.Sprintf("Run cooldown active. Please wait %ds.", retryAfter),
				Cooldown:      true,
				RetryAfterSec: retryAfter,
			})
		case errors.Is(err, dbgexec.ErrInFlight):
			r.Sink.SendToUser(userID, "error", map[string]string{"message": "execution already in progress"})
		default:
			r.Sink.SendToUser(userID, "run_result", types.RunResultEvent{
				Status: "ERROR",
				Stderr: err.Error(),
			})
		}
		return
	}

	r.Sink.SendToUser(userID, "run_result", types.RunResultEvent{
		Status:       resp.Status,
		PassedCount:  resp.PassedCount,
		TotalCount:   resp.TotalCount,
		Stdout:       resp.Stdout,
		Stderr:       resp.Stderr,
		CompileError: resp.CompileError,
		TimedOut:     resp.TimedOut,
		ExecTimeMs:   resp.ExecTimeMs,
		PeakMemoryKb: resp.PeakMemoryKb,
		Cached:       resp.Cached,
		TestCases:    resp.TestCases,
	})
}

func (r *DebugRoom) HandleSubmit(ctx context.Context, userID, code string) {
	sum := sha256.Sum256([]byte(strings.ReplaceAll(strings.TrimSpace(code), "\r\n", "\n")))
	codeHash := hex.EncodeToString(sum[:])

	r.mu.Lock()
	if r.Closed || r.Phase != "ACTIVE" {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "match is not active"})
		return
	}
	ps := r.Players[userID]
	if ps == nil {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "not a participant in this match"})
		return
	}
	if ps.Lives <= 0 || ps.Status == "ELIMINATED" {
		lives := ps.Lives
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "submission_result", types.SubmissionResultEvent{
			Status:         "ERROR",
			LivesRemaining: lives,
			Error:          "You have no lives remaining.",
		})
		return
	}
	if ps.Solved {
		lives := ps.Lives
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "submission_result", types.SubmissionResultEvent{
			Status:         "ACCEPTED",
			LivesRemaining: lives,
		})
		return
	}
	if ps.Submitting {
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "error", map[string]string{"message": "submission already in progress"})
		return
	}
	if ps.LastSubmitHash != "" && ps.LastSubmitHash == codeHash {
		lives := ps.Lives
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "submission_result", types.SubmissionResultEvent{
			Status:         "ERROR",
			LivesRemaining: lives,
			Error:          "Identical code already submitted. Edit your fix before resubmitting.",
		})
		return
	}

	ps.Submitting = true
	ps.CurrentDraft = code
	problemID := r.ProblemID
	lang := r.Language
	r.mu.Unlock()

	defer func() {
		r.mu.Lock()
		if cur := r.Players[userID]; cur != nil {
			cur.Submitting = false
		}
		r.mu.Unlock()
	}()

	resp, _, err := r.Exec.Execute(ctx, types.DebugExecuteHTTPRequest{
		ProblemID: problemID,
		Language:  lang,
		UserID:    userID,
		Mode:      "submit",
		Code:      code,
	})
	if err != nil {
		r.mu.Lock()
		lives := ps.Lives
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "submission_result", types.SubmissionResultEvent{
			Status:         "ERROR",
			LivesRemaining: lives,
			Error:          err.Error(),
		})
		return
	}

	if resp.Status == "RUNNER_ERROR" || (resp.Status == "ACCEPTED" && (resp.TotalCount <= 0 || (r.TotalCases > 0 && resp.TotalCount != r.TotalCases))) {
		r.mu.Lock()
		lives := ps.Lives
		r.mu.Unlock()
		r.Sink.SendToUser(userID, "submission_result", types.SubmissionResultEvent{
			Status:         "RUNNER_ERROR",
			LivesRemaining: lives,
			Stderr:         resp.Stderr,
			Error:          "Sandbox runner error (no life deducted).",
		})
		return
	}

	if r.Store != nil {
		subCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = r.Store.RecordSubmission(subCtx, db.SubmissionCreateParams{
			UserID:      userID,
			ProblemID:   problemID,
			MatchID:     r.ID,
			Code:        code,
			Language:    lang,
			Status:      resp.Status,
			PassedCount: resp.PassedCount,
			TotalCount:  resp.TotalCount,
		})
		cancel()
	}

	now := time.Now()
	r.mu.Lock()
	if r.Closed || r.Phase != "ACTIVE" {
		r.mu.Unlock()
		return
	}

	if resp.TotalCount > 0 {
		r.TotalCases = resp.TotalCount
		ps.TotalCases = resp.TotalCount
	}

	elapsed := max(0, int(now.Sub(r.StartedAt).Seconds()))
	remaining := r.remainingSecLocked(now)
	ps.Submissions++
	ps.LastSubmitHash = codeHash

	fixes := max(0, resp.PassedCount-r.BaselinePassed)
	if fixes > ps.FixesCount || resp.PassedCount > ps.BestPassed {
		ps.BestPassed = resp.PassedCount
		ps.FixesCount = fixes
		ps.BestPassedAt = &elapsed
	}

	var settleWinner *string
	var settleReason string
	pointsAwarded := 0

	if resp.Status == "ACCEPTED" {
		ps.Solved = true
		ps.Status = "DONE"
		ps.SolvedAtSec = &elapsed
		pointsAwarded = r.BasePoints + min(100, remaining/6) + ps.Lives*10
		ps.Points = pointsAwarded

		winner := userID
		settleWinner = &winner
		settleReason = "solved"
		r.Closed = true
		r.Phase = "ENDED"
		r.stopTimersLocked()
	} else {
		ps.Lives = max(0, ps.Lives-1)
		maxFixes := max(1, resp.TotalCount-r.BaselinePassed)
		partial := int(math.Round(float64(ps.FixesCount) / float64(maxFixes) * float64(r.BasePoints) * 0.5))
		if partial > ps.Points {
			ps.Points = partial
		}

		if ps.Lives == 0 {
			ps.Status = "ELIMINATED"
			opp := r.opponentOfLocked(userID)
			settleWinner = &opp
			settleReason = "opponent_eliminated"
			r.Closed = true
			r.Phase = "ENDED"
			r.stopTimersLocked()
		}
	}

	livesRemaining := ps.Lives
	r.broadcastRoomStateLocked(now)
	r.mu.Unlock()

	r.Sink.SendToUser(userID, "submission_result", types.SubmissionResultEvent{
		Status:         resp.Status,
		PassedCount:    resp.PassedCount,
		TotalCount:     resp.TotalCount,
		PointsAwarded:  pointsAwarded,
		LivesRemaining: livesRemaining,
		Stdout:         resp.Stdout,
		Stderr:         resp.Stderr,
		CompileError:   resp.CompileError,
		TimedOut:       resp.TimedOut,
		ExecTimeMs:     resp.ExecTimeMs,
		PeakMemoryKb:   resp.PeakMemoryKb,
		Cached:         resp.Cached,
		TestCases:      resp.TestCases,
	})

	if settleReason != "" {
		r.settleAndEmitEnd(settleWinner, settleReason, now)
	}
}

func (r *DebugRoom) HandleLeave(userID string) {
	r.mu.Lock()
	if r.Closed {
		r.mu.Unlock()
		return
	}
	if _, ok := r.Players[userID]; !ok {
		r.mu.Unlock()
		return
	}
	if r.Phase == "MATCH_FOUND" {
		r.mu.Unlock()
		r.CancelReadyWait(userID, "opponent_cancelled")
		return
	}
	opp := r.opponentOfLocked(userID)
	r.Closed = true
	r.Phase = "ENDED"
	r.stopTimersLocked()
	r.mu.Unlock()

	r.settleAndEmitEnd(&opp, "opponent_forfeit", time.Now())
}

func (r *DebugRoom) HandleDisconnect(userID string) {
	r.mu.Lock()
	if r.Closed {
		r.mu.Unlock()
		return
	}
	if _, ok := r.Players[userID]; !ok {
		r.mu.Unlock()
		return
	}
	if r.Phase == "MATCH_FOUND" {
		r.mu.Unlock()
		r.CancelReadyWait(userID, "player_disconnected")
		return
	}

	if oldTimer, exists := r.GraceTimers[userID]; exists && oldTimer != nil {
		oldTimer.Stop()
	}
	r.GraceTimers[userID] = time.AfterFunc(r.Timing.DisconnectGrace, func() {
		r.onDisconnectGraceExpired(userID)
	})
	r.mu.Unlock()
}

func (r *DebugRoom) onDisconnectGraceExpired(userID string) {
	r.mu.Lock()
	if r.Closed || r.Phase != "ACTIVE" {
		r.mu.Unlock()
		return
	}
	opp := r.opponentOfLocked(userID)
	bothDisconnected := r.GraceTimers[opp] != nil
	r.Closed = true
	r.Phase = "ENDED"
	r.stopTimersLocked()
	r.mu.Unlock()

	if bothDisconnected {
		r.settleAndEmitEnd(nil, "abandoned", time.Now())
		return
	}
	r.settleAndEmitEnd(&opp, "opponent_disconnect", time.Now())
}

func (r *DebugRoom) runActiveLoop(stopCh chan struct{}) {
	r.mu.Lock()
	remaining := time.Until(r.Deadline)
	r.mu.Unlock()
	if remaining < 0 {
		remaining = 0
	}

	deadlineTimer := time.NewTimer(remaining)
	syncTicker := time.NewTicker(r.Timing.SyncInterval)
	defer deadlineTimer.Stop()
	defer syncTicker.Stop()

	for {
		select {
		case <-stopCh:
			return
		case now := <-deadlineTimer.C:
			r.mu.Lock()
			if r.Closed || r.Phase != "ACTIVE" {
				r.mu.Unlock()
				return
			}
			winner := r.computeTimeoutWinnerLocked()
			r.Closed = true
			r.Phase = "ENDED"
			r.stopTimersLocked()
			r.mu.Unlock()
			reason := "timeout"
			if winner == nil {
				reason = "draw"
			}
			r.settleAndEmitEnd(winner, reason, now)
			return
		case now := <-syncTicker.C:
			r.mu.Lock()
			if !r.Closed && r.Phase == "ACTIVE" {
				r.broadcastRoomStateLocked(now)
			}
			r.mu.Unlock()
		}
	}
}

func (r *DebugRoom) computeTimeoutWinnerLocked() *string {
	p1 := r.Players[r.PlayerOrder[0]]
	p2 := r.Players[r.PlayerOrder[1]]

	if p1.FixesCount != p2.FixesCount {
		if p1.FixesCount > p2.FixesCount {
			id := p1.UserID
			return &id
		}
		id := p2.UserID
		return &id
	}

	// If neither player improved beyond baselinePassed, match ends as Draw (0 XP/unrated).
	if p1.FixesCount == 0 {
		return nil
	}

	if p1.Lives != p2.Lives {
		if p1.Lives > p2.Lives {
			id := p1.UserID
			return &id
		}
		id := p2.UserID
		return &id
	}

	if p1.BestPassedAt != nil && p2.BestPassedAt != nil && *p1.BestPassedAt != *p2.BestPassedAt {
		if *p1.BestPassedAt < *p2.BestPassedAt {
			id := p1.UserID
			return &id
		}
		id := p2.UserID
		return &id
	}

	return nil
}

func (r *DebugRoom) settleAndEmitEnd(winnerID *string, reason string, endedAt time.Time) {
	r.mu.Lock()
	p1ID, p2ID := r.PlayerOrder[0], r.PlayerOrder[1]
	p1 := *r.Players[p1ID]
	p2 := *r.Players[p2ID]
	elapsedSec := max(0, int(endedAt.Sub(r.StartedAt).Seconds()))
	r.mu.Unlock()

	outcomeIn := elo.MatchOutcomeInput{
		WinnerID:      winnerID,
		P1ID:          p1ID,
		P2ID:          p2ID,
		Reason:        reason,
		ElapsedSec:    elapsedSec,
		P1Fixes:       p1.FixesCount,
		P2Fixes:       p2.FixesCount,
		P1SolvedAtSec: p1.SolvedAtSec,
		P2SolvedAtSec: p2.SolvedAtSec,
	}

	rated := elo.IsRatedMatch(outcomeIn)

	var eloUpdates map[string]*types.EloUpdate
	if rated && r.EventID == nil {
		p1Outcome := 0.5
		if winnerID != nil {
			if *winnerID == p1ID {
				p1Outcome = 1.0
			} else {
				p1Outcome = 0.0
			}
		}
		u1, u2 := elo.CalculateElo(p1.InitialElo, p2.InitialElo, p1Outcome)
		eloUpdates = map[string]*types.EloUpdate{
			p1ID: &u1,
			p2ID: &u2,
		}
	}

	base1, base2 := elo.ComputeBaseXP(outcomeIn)
	xp1, xp2 := base1, base2
	if r.Redis != nil {
		xpCtx, xpCancel := context.WithTimeout(context.Background(), 3*time.Second)
		xp1, xp2 = elo.ApplyAntiFarmCaps(xpCtx, r.Redis, endedAt, p1ID, p2ID, base1, base2)
		xpCancel()
	}

	xpUpdates := map[string]*types.XpUpdate{
		p1ID: {Awarded: xp1},
		p2ID: {Awarded: xp2},
	}

	if r.Store != nil {
		dbCtx, dbCancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, err := r.Store.SettleMatch(dbCtx, db.MatchSettleParams{
			MatchID:     r.ID,
			EventID:     r.EventID,
			Player1ID:   p1ID,
			Player2ID:   p2ID,
			WinnerID:    winnerID,
			Player1Pts:  p1.Points,
			Player2Pts:  p2.Points,
			UpdateStats: rated && r.EventID == nil,
			EloUpdates:  eloUpdates,
			XPUpdates:   xpUpdates,
			Metadata: map[string]any{
				"mode":           "debug",
				"language":       r.Language,
				"reason":         reason,
				"rated":          rated,
				"elapsedSec":     elapsedSec,
				"baselinePassed": r.BaselinePassed,
				"p1": map[string]any{
					"fixes":      p1.FixesCount,
					"bestPassed": p1.BestPassed,
					"livesLeft":  p1.Lives,
					"submits":    p1.Submissions,
					"points":     p1.Points,
					"xpAwarded":  xp1,
				},
				"p2": map[string]any{
					"fixes":      p2.FixesCount,
					"bestPassed": p2.BestPassed,
					"livesLeft":  p2.Lives,
					"submits":    p2.Submissions,
					"points":     p2.Points,
					"xpAwarded":  xp2,
				},
				"eloUpdates": eloUpdates,
			},
		})
		dbCancel()
		if err != nil {
			log.Printf("[room %s] SettleMatch failed: %v", r.ID, err)
		}
	}

	clearCtx, clearCancel := context.WithTimeout(context.Background(), 2*time.Second)
	r.Sink.ClearDrafts(clearCtx, r.ID, p1ID, p2ID)
	clearCancel()

	endPayload := types.MatchEndedEvent{
		RoomID:     r.ID,
		WinnerID:   winnerID,
		Reason:     reason,
		EloUpdates: eloUpdates,
		XpUpdates:  xpUpdates,
	}
	for _, uid := range []string{p1ID, p2ID} {
		r.Sink.SendToUser(uid, "match_ended", endPayload)
	}
	log.Printf("[room %s] match_ended reason=%s winner=%v elapsed=%ds", r.ID, reason, winnerID, elapsedSec)
	r.Sink.OnRoomClosed(r.ID, p1ID, p2ID)
}
