package types

import "encoding/json"

// WSMessage represents the newline-delimited JSON WebSocket frame contract used by ArenaSocket.
type WSMessage struct {
	Event string `json:"event"`
	Data  any    `json:"data,omitempty"`
}

// InboundWSMessage preserves raw event data for typed decoding per event handler.
type InboundWSMessage struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}

type JoinQueuePayload struct {
	Mode     string `json:"mode"`
	Language string `json:"language,omitempty"`
	EventID  string `json:"eventId,omitempty"`
}

type QueueStatusPayload struct {
	EventID string `json:"eventId,omitempty"`
}

type RoomOnlyPayload struct {
	RoomID string `json:"roomId"`
}

type AutoSaveDraftPayload struct {
	RoomID string `json:"roomId"`
	Code   string `json:"code"`
}

type RoomExecutePayload struct {
	RoomID    string `json:"roomId,omitempty"`
	ProblemID string `json:"problemId,omitempty"`
	Language  string `json:"language,omitempty"`
	Code      string `json:"code"`
}

type QueueJoinedEvent struct {
	Mode     string `json:"mode"`
	Language string `json:"language,omitempty"`
	Size     int    `json:"size"`
}

type QueueStatusEvent struct {
	Status           string         `json:"status"`
	DebugQueueLength int            `json:"debugQueueLength"`
	DebugByLanguage  map[string]int `json:"debugByLanguage,omitempty"`
	CodeQueueLength  int            `json:"codeQueueLength"`
	McqQueueLength   int            `json:"mcqQueueLength"`
	TotalInQueue     int            `json:"totalInQueue"`
}

type MatchFoundEvent struct {
	RoomID           string  `json:"roomId"`
	OpponentID       string  `json:"opponentId"`
	OpponentUsername string  `json:"opponentUsername"`
	OpponentElo      int     `json:"opponentElo"`
	OpponentAvatar   *string `json:"opponentAvatar,omitempty"`
	Mode             string  `json:"mode"`
	Language         string  `json:"language"`
	EventID          *string `json:"eventId,omitempty"`
}

type PlayerReadyUpdateEvent struct {
	RoomID       string   `json:"roomId"`
	ReadyUserIDs []string `json:"readyUserIds"`
	AllReady     bool     `json:"allReady"`
}

type MatchCancelledEvent struct {
	RoomID      string `json:"roomId"`
	CancelledBy string `json:"cancelledBy,omitempty"`
	Reason      string `json:"reason"`
}

type MatchStartEvent struct {
	RoomID    string `json:"roomId"`
	Mode      string `json:"mode"`
	Language  string `json:"language"`
	ProblemID string `json:"problemId"`
}

type RoomPlayerState struct {
	Username         string `json:"username"`
	CurrentStage     int    `json:"currentStage"`
	Status           string `json:"status"`
	Lives            int    `json:"lives"`
	Points           int    `json:"points"`
	SubmissionsCount int    `json:"submissionsCount"`
	BestPassed       int    `json:"bestPassed"`
	BestPassedTotal  int    `json:"bestPassedTotal"`
	FixesCount       int    `json:"fixesCount"`
	BaselinePassed   int    `json:"baselinePassed"`
	Solved           bool   `json:"solved"`
	SolvedElapsedSec *int   `json:"solvedElapsedSec,omitempty"`
	CurrentDraft     string `json:"currentDraft,omitempty"`
}

type RoomStateUpdateEvent struct {
	RoomID             string                     `json:"roomId"`
	Mode               string                     `json:"mode"`
	Language           string                     `json:"language"`
	Status             string                     `json:"status"`
	CurrentStage       int                        `json:"currentStage"`
	StageTimeRemaining int                        `json:"stageTimeRemaining"`
	Problems           []string                   `json:"problems"`
	PlayerIDs          []string                   `json:"playerIds"`
	Players            map[string]RoomPlayerState `json:"players"`
}

type RunResultEvent struct {
	Status        string            `json:"status"`
	PassedCount   int               `json:"passedCount"`
	TotalCount    int               `json:"totalCount"`
	Stdout        string            `json:"stdout"`
	Stderr        string            `json:"stderr"`
	CompileError  string            `json:"compileError,omitempty"`
	TimedOut      bool              `json:"timedOut"`
	ExecTimeMs    int64             `json:"execTimeMs"`
	PeakMemoryKb  int64             `json:"peakMemoryKb,omitempty"`
	Cached        bool              `json:"cached"`
	Cooldown      bool              `json:"cooldown,omitempty"`
	RetryAfterSec int64             `json:"retryAfterSec,omitempty"`
	TestCases     []DebugCaseResult `json:"testCases,omitempty"`
}

type SubmissionResultEvent struct {
	Status         string            `json:"status"`
	PassedCount    int               `json:"passedCount"`
	TotalCount     int               `json:"totalCount"`
	PointsAwarded  int               `json:"pointsAwarded"`
	LivesRemaining int               `json:"livesRemaining"`
	Stdout         string            `json:"stdout,omitempty"`
	Stderr         string            `json:"stderr,omitempty"`
	CompileError   string            `json:"compileError,omitempty"`
	TimedOut       bool              `json:"timedOut"`
	ExecTimeMs     int64             `json:"execTimeMs"`
	PeakMemoryKb   int64             `json:"peakMemoryKb,omitempty"`
	Cached         bool              `json:"cached"`
	Error          string            `json:"error,omitempty"`
	TestCases      []DebugCaseResult `json:"testCases,omitempty"`
}

type EloUpdate struct {
	OldElo int `json:"oldElo"`
	NewElo int `json:"newElo"`
	Delta  int `json:"delta"`
}

type XpUpdate struct {
	Awarded int `json:"awarded"`
	TotalXp int `json:"totalXp,omitempty"`
}

type MatchEndedEvent struct {
	RoomID     string                `json:"roomId"`
	WinnerID   *string               `json:"winnerId"`
	Reason     string                `json:"reason"`
	EloUpdates map[string]*EloUpdate `json:"eloUpdates,omitempty"`
	XpUpdates  map[string]*XpUpdate  `json:"xpUpdates,omitempty"`
}
