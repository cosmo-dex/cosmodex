package types

import "encoding/json"

type DebugJudgeCase struct {
	Index     int             `json:"index"`
	Name      string          `json:"name"`
	IsPublic  bool            `json:"isPublic"`
	Action    string          `json:"action"`
	Input     json.RawMessage `json:"input"`
	Expected  json.RawMessage `json:"expected"`
	Tolerance float64         `json:"tolerance,omitempty"`
}

type DebugJudgeConfig struct {
	WorkerFilename string           `json:"workerFilename"`
	WorkerTemplate string           `json:"workerTemplate"`
	Cases          []DebugJudgeCase `json:"cases"`
}

type DebugProblemConfig struct {
	Filename       string           `json:"filename"`
	ErrorLog       string           `json:"errorLog"`
	Symptoms       []string         `json:"symptoms"`
	BaselinePassed int              `json:"baselinePassed"`
	BugCount       int              `json:"bugCount"`
	Judge          DebugJudgeConfig `json:"judge"`
}

// SanitizedDebugConfig strips server-only judge definitions before sending to clients.
type SanitizedDebugConfig struct {
	Filename       string   `json:"filename"`
	ErrorLog       string   `json:"errorLog"`
	Symptoms       []string `json:"symptoms"`
	BaselinePassed int      `json:"baselinePassed"`
	BugCount       int      `json:"bugCount"`
}

type PublicTestCase struct {
	ID        string `json:"id"`
	ProblemID string `json:"problemId"`
	Name      string `json:"name,omitempty"`
	Input     string `json:"input"`
	Expected  string `json:"expected"`
	IsPublic  bool   `json:"isPublic"`
}

type PublicExampleJSON struct {
	Index    int    `json:"index"`
	Name     string `json:"name"`
	Input    string `json:"input"`
	Expected string `json:"expected"`
}

type ProblemRecord struct {
	ID             string                `json:"id"`
	VariantID      string                `json:"variantId,omitempty"`
	Title          string                `json:"title"`
	Description    string                `json:"description"`
	Difficulty     string                `json:"difficulty"`
	ProblemType    string                `json:"problemType"`
	Language       *string               `json:"language,omitempty"`
	IsActive       bool                  `json:"isActive"`
	BasePoints     int                   `json:"basePoints"`
	TimeLimitSec   int                   `json:"timeLimitSec"`
	MemoryLimitMb  int                   `json:"memoryLimitMb"`
	StarterCodes   map[string]string     `json:"starterCodes"`
	Tags           []string              `json:"tags"`
	DebugConfig    *DebugProblemConfig   `json:"-"`
	SanitizedDebug *SanitizedDebugConfig `json:"debugConfig,omitempty"`
	TestCases      []PublicTestCase      `json:"testCases"`
	TotalTestCount int                   `json:"totalTestCount,omitempty"`
}

type RunnerExecuteRequest struct {
	JobID          string           `json:"jobId"`
	Language       string           `json:"language"`
	UserFilename   string           `json:"userFilename"`
	UserSource     string           `json:"userSource"`
	WorkerFilename string           `json:"workerFilename"`
	WorkerSource   string           `json:"workerSource"`
	Cases          []DebugJudgeCase `json:"cases"`
	SuppressStdout bool             `json:"suppressStdout"`
	TimeLimitSec   int              `json:"timeLimitSec"`
	MemoryLimitMb  int              `json:"memoryLimitMb"`
}

type WorkerRequest struct {
	ID     string          `json:"id"`
	Action string          `json:"action"`
	Input  json.RawMessage `json:"input"`
}

type WorkerResponse struct {
	ID    string          `json:"id,omitempty"`
	OK    bool            `json:"ok"`
	Value json.RawMessage `json:"value,omitempty"`
	Error string          `json:"error,omitempty"`
}

type DebugCaseResult struct {
	Index    int    `json:"index"`
	Name     string `json:"name"`
	Passed   bool   `json:"passed"`
	IsPublic bool   `json:"isPublic"`
	Expected string `json:"expected,omitempty"`
	Actual   string `json:"actual,omitempty"`
	Error    string `json:"error,omitempty"`
}

type ExecuteResponse struct {
	Status        string            `json:"status"`
	PassedCount   int               `json:"passedCount"`
	TotalCount    int               `json:"totalCount"`
	Stdout        string            `json:"stdout,omitempty"`
	Stderr        string            `json:"stderr,omitempty"`
	CompileError  string            `json:"compileError,omitempty"`
	TimedOut      bool              `json:"timedOut"`
	ExecTimeMs    int64             `json:"execTimeMs"`
	PeakMemoryKb  int64             `json:"peakMemoryKb,omitempty"`
	TimeLimitSec  int               `json:"timeLimitSec,omitempty"`
	MemoryLimitMb int               `json:"memoryLimitMb,omitempty"`
	Cached        bool              `json:"cached"`
	TestCases     []DebugCaseResult `json:"testCases,omitempty"`
}

type DebugExecuteHTTPRequest struct {
	ProblemID string `json:"problemId"`
	Language  string `json:"language,omitempty"`
	UserID    string `json:"userId"`
	Mode      string `json:"mode"` // "run" | "submit"
	Code      string `json:"code"`
}
