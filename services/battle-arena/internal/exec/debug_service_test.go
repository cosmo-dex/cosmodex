package exec

import (
	"encoding/json"
	"testing"

	"cosmodex/battle-arena/internal/types"
)

func TestSelectCasesFiltersPublicOnRun(t *testing.T) {
	all := []types.DebugJudgeCase{
		{Index: 1, Name: "pub1", IsPublic: true, Input: json.RawMessage(`1`), Expected: json.RawMessage(`1`)},
		{Index: 2, Name: "hid1", IsPublic: false, Input: json.RawMessage(`2`), Expected: json.RawMessage(`2`)},
	}

	runCases := selectCases(all, "run")
	if len(runCases) != 1 || runCases[0].Name != "pub1" {
		t.Fatalf("expected only public cases on run, got %+v", runCases)
	}

	subCases := selectCases(all, "submit")
	if len(subCases) != 2 {
		t.Fatalf("expected all cases on submit, got %+v", subCases)
	}
}

func TestSanitizeAndValidateResultRejectsMismatchAndSuppressesSubmitStdout(t *testing.T) {
	mismatched := &types.ExecuteResponse{
		Status:      "ACCEPTED",
		PassedCount: 1,
		TotalCount:  1,
		TestCases:   []types.DebugCaseResult{{Index: 1, Name: "cheat", Passed: true, IsPublic: true}},
	}
	SanitizeAndValidateResult(mismatched, "submit", 8)
	if mismatched.Status != "RUNNER_ERROR" || mismatched.PassedCount != 0 {
		t.Fatalf("expected mismatched verdict to become RUNNER_ERROR, got %+v", mismatched)
	}

	validSubmit := &types.ExecuteResponse{
		Status:      "WRONG_ANSWER",
		PassedCount: 1,
		TotalCount:  2,
		Stdout:      "SECRET_HIDDEN_INPUT_DUMP",
		TestCases: []types.DebugCaseResult{
			{Index: 1, Name: "pub1", Passed: true, IsPublic: true, Actual: "1"},
			{Index: 2, Name: "hid1", Passed: false, IsPublic: false, Error: "Hidden test failed"},
		},
	}
	SanitizeAndValidateResult(validSubmit, "submit", 2)
	if validSubmit.Stdout != "" {
		t.Fatalf("expected submit stdout to be suppressed, got %q", validSubmit.Stdout)
	}
	if len(validSubmit.TestCases) != 1 || !validSubmit.TestCases[0].IsPublic {
		t.Fatalf("expected hidden test stripped on submit, got %+v", validSubmit.TestCases)
	}

	validRun := &types.ExecuteResponse{
		Status:      "ACCEPTED",
		PassedCount: 1,
		TotalCount:  1,
		Stdout:      "debug print",
		TestCases:   []types.DebugCaseResult{{Index: 1, Name: "pub1", Passed: true, IsPublic: true}},
	}
	SanitizeAndValidateResult(validRun, "run", 1)
	if validRun.Stdout != "debug print" {
		t.Fatalf("expected run stdout preserved, got %q", validRun.Stdout)
	}
}

func TestBuildCacheKeyIsolatesByLanguage(t *testing.T) {
	pyKey := buildCacheKey("prob-1", "python", "submit", "code")
	jsKey := buildCacheKey("prob-1", "javascript", "submit", "code")
	if pyKey == jsKey {
		t.Fatalf("expected distinct cache keys per language, both got %q", pyKey)
	}
}
