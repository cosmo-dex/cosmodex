package types

type DebugHarnessConfig struct {
	RunTemplate    string `json:"runTemplate"`
	SubmitTemplate string `json:"submitTemplate"`
}

type DebugProblemConfig struct {
	Filename       string             `json:"filename"`
	ErrorLog       string             `json:"errorLog"`
	Symptoms       []string           `json:"symptoms"`
	BaselinePassed int                `json:"baselinePassed"`
	BugCount       int                `json:"bugCount"`
	Harness        DebugHarnessConfig `json:"harness"`
}

// SanitizedDebugConfig strips server-only harness templates before sending to clients.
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
	Input     string `json:"input"`
	Expected  string `json:"expected"`
	IsPublic  bool   `json:"isPublic"`
}

type ProblemRecord struct {
	ID              string                `json:"id"`
	Title           string                `json:"title"`
	Description     string                `json:"description"`
	Difficulty      string                `json:"difficulty"`
	ProblemType     string                `json:"problemType"`
	Language        *string               `json:"language,omitempty"`
	IsActive        bool                  `json:"isActive"`
	BasePoints      int                   `json:"basePoints"`
	TimeLimitSec    int                   `json:"timeLimitSec"`
	MemoryLimitMb   int                   `json:"memoryLimitMb"`
	StarterCodes    map[string]string     `json:"starterCodes"`
	Tags            []string              `json:"tags"`
	DebugConfig     *DebugProblemConfig   `json:"-"`
	SanitizedDebug  *SanitizedDebugConfig `json:"debugConfig,omitempty"`
	TestCases       []PublicTestCase      `json:"testCases"`
	TotalTestCount  int                   `json:"totalTestCount,omitempty"`
}

type RunnerExecuteRequest struct {
	JobID         string `json:"jobId"`
	Language      string `json:"language"`
	Filename      string `json:"filename"`
	Source        string `json:"source"`
	Nonce         string `json:"nonce"`
	TimeLimitSec  int    `json:"timeLimitSec"`
	MemoryLimitMb int    `json:"memoryLimitMb"`
}

type DebugCaseResult struct {
	Index    int    `json:"index"`
	Name     string `json:"name"`
	Passed   bool   `json:"passed"`
	IsPublic bool   `json:"isPublic"`
	Actual   string `json:"actual,omitempty"`
	Error    string `json:"error,omitempty"`
}

type DebugVerdict struct {
	PassedCount int               `json:"passedCount"`
	TotalCount  int               `json:"totalCount"`
	Cases       []DebugCaseResult `json:"cases"`
}

type ExecuteResponse struct {
	Status       string            `json:"status"`
	PassedCount  int               `json:"passedCount"`
	TotalCount   int               `json:"totalCount"`
	Stdout       string            `json:"stdout,omitempty"`
	Stderr       string            `json:"stderr,omitempty"`
	CompileError string            `json:"compileError,omitempty"`
	TimedOut     bool              `json:"timedOut"`
	ExecTimeMs   int64             `json:"execTimeMs"`
	Cached       bool              `json:"cached"`
	TestCases    []DebugCaseResult `json:"testCases,omitempty"`
}

type DebugExecuteHTTPRequest struct {
	ProblemID string `json:"problemId"`
	UserID    string `json:"userId"`
	Mode      string `json:"mode"` // "run" | "submit"
	Code      string `json:"code"`
}
