package judge

import (
	"encoding/json"
	"testing"

	"cosmodex/battle-arena/internal/types"
)

func TestCompareValueExactAndTolerance(t *testing.T) {
	ok, actual, err := CompareValue(json.RawMessage(`40.004`), json.RawMessage(`40.0`), 0.01)
	if err != nil || !ok {
		t.Fatalf("expected tolerance match, got ok=%v actual=%q err=%v", ok, actual, err)
	}

	ok, _, err = CompareValue(json.RawMessage(`40.05`), json.RawMessage(`40.0`), 0.01)
	if err != nil || ok {
		t.Fatalf("expected tolerance mismatch")
	}

	// Exact integer equality without tolerance (64-bit safe check: 3000000000 vs overflowed negative)
	ok, _, err = CompareValue(json.RawMessage(`3000000000`), json.RawMessage(`3000000000`), 0)
	if err != nil || !ok {
		t.Fatalf("expected exact large number match")
	}
	ok, _, err = CompareValue(json.RawMessage(`-1294967296`), json.RawMessage(`3000000000`), 0)
	if err != nil || ok {
		t.Fatalf("expected overflow mismatch")
	}
}

func TestCompareValueNestedStructuresAndTypes(t *testing.T) {
	ok, _, err := CompareValue(
		json.RawMessage(`{"b": 2, "a": [1, {"x": true, "y": "ok"}]}`),
		json.RawMessage(`{"a": [1, {"y": "ok", "x": true}], "b": 2}`),
		0,
	)
	if err != nil || !ok {
		t.Fatalf("expected key-order independent match, got ok=%v err=%v", ok, err)
	}

	mismatches := [][2]string{
		{`"1"`, `1`},
		{`null`, `false`},
		{`{"a": 1, "b": 2}`, `{"a": 1}`},
		{`[1, 2]`, `[2, 1]`},
		{`NaN`, `0`},
	}
	for _, pair := range mismatches {
		ok, _, err := CompareValue(json.RawMessage(pair[0]), json.RawMessage(pair[1]), 0.01)
		if err == nil && ok {
			t.Fatalf("expected mismatch for actual=%s expected=%s", pair[0], pair[1])
		}
	}
}

func TestValidateExpectedCountAndBuildCaseResult(t *testing.T) {
	if !ValidateExpectedCount(8, 8) || ValidateExpectedCount(1, 8) || ValidateExpectedCount(0, 0) {
		t.Fatalf("unexpected ValidateExpectedCount behavior")
	}

	hiddenFail := BuildCaseResult(
		types.DebugJudgeCase{Index: 5, Name: "secret_case", IsPublic: false, Expected: json.RawMessage(`{"secret":1}`)},
		false,
		`{"leak":true}`,
		"detailed secret error",
	)
	if hiddenFail.Expected != "" || hiddenFail.Actual != "" || hiddenFail.Error != "Hidden test failed" {
		t.Fatalf("expected hidden case details redacted, got %+v", hiddenFail)
	}

	pubFail := BuildCaseResult(
		types.DebugJudgeCase{Index: 1, Name: "pub_case", IsPublic: true, Expected: json.RawMessage(`{"count": 2, "bySku": {"A1": 5, "B2": 1}}`)},
		false,
		FormatActual(json.RawMessage(`{"bySku":{"B2":1,"A1":3},"count":2}`)),
		"",
	)
	if pubFail.Expected != `{"bySku":{"A1":5,"B2":1},"count":2}` {
		t.Fatalf("expected canonical sorted Expected, got %q", pubFail.Expected)
	}
	if pubFail.Actual != `{"bySku":{"A1":3,"B2":1},"count":2}` || pubFail.Error != "" {
		t.Fatalf("expected canonical Actual and empty Error on mismatch, got %+v", pubFail)
	}

	if got := FormatActual(json.RawMessage(`40.0`)); got != "40" {
		t.Fatalf("expected 40.0 formatted as 40, got %q", got)
	}
	if got := FormatActual(json.RawMessage(`3000000000`)); got != "3000000000" {
		t.Fatalf("expected large int preserved, got %q", got)
	}
	if got := FormatActual(json.RawMessage(`25.5`)); got != "25.5" {
		t.Fatalf("expected fractional float preserved, got %q", got)
	}
}
