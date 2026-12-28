package judge

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"

	"cosmodex/battle-arena/internal/types"
)

const MaxFormattedActualBytes = 512

func decodeStrict(raw json.RawMessage) (any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("empty JSON value")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

func valuesEqual(actual, expected any, tolerance float64) bool {
	if expected == nil {
		return actual == nil
	}
	if actual == nil {
		return false
	}

	switch exp := expected.(type) {
	case bool:
		act, ok := actual.(bool)
		return ok && act == exp
	case string:
		act, ok := actual.(string)
		return ok && act == exp
	case float64:
		act, ok := actual.(float64)
		if !ok || math.IsNaN(act) || math.IsInf(act, 0) || math.IsNaN(exp) || math.IsInf(exp, 0) {
			return false
		}
		if tolerance > 0 {
			return math.Abs(act-exp) <= tolerance
		}
		return act == exp
	case []any:
		act, ok := actual.([]any)
		if !ok || len(act) != len(exp) {
			return false
		}
		for i := range exp {
			if !valuesEqual(act[i], exp[i], tolerance) {
				return false
			}
		}
		return true
	case map[string]any:
		act, ok := actual.(map[string]any)
		if !ok || len(act) != len(exp) {
			return false
		}
		for k, ev := range exp {
			av, exists := act[k]
			if !exists || !valuesEqual(av, ev, tolerance) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

// CompareValue structurally compares two JSON values, applying tolerance to numeric comparisons when > 0.
func CompareValue(actual, expected json.RawMessage, tolerance float64) (bool, string, error) {
	actVal, err := decodeStrict(actual)
	if err != nil {
		return false, "", fmt.Errorf("invalid worker output: %w", err)
	}
	expVal, err := decodeStrict(expected)
	if err != nil {
		return false, "", fmt.Errorf("invalid expected output: %w", err)
	}
	return valuesEqual(actVal, expVal, tolerance), FormatActual(actual), nil
}

func canonicalizeValue(v any) any {
	switch val := v.(type) {
	case json.Number:
		if i, err := val.Int64(); err == nil {
			return i
		}
		if f, err := val.Float64(); err == nil {
			// Marshal whole-number floats like 40.0 consistently with integer 40 across languages.
			if !math.IsNaN(f) && !math.IsInf(f, 0) && math.Trunc(f) == f && f >= math.MinInt64 && f <= math.MaxInt64 {
				return int64(f)
			}
			return f
		}
		return val.String()
	case []any:
		out := make([]any, len(val))
		for i := range val {
			out[i] = canonicalizeValue(val[i])
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			out[k] = canonicalizeValue(item)
		}
		return out
	default:
		return v
	}
}

// FormatActual returns a canonical single-line JSON representation (sorted object keys,
// normalized numbers like 40.0 -> 40) truncated to MaxFormattedActualBytes.
func FormatActual(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return ""
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err == nil {
		if encoded, mErr := json.Marshal(canonicalizeValue(v)); mErr == nil {
			s := string(encoded)
			if len(s) > MaxFormattedActualBytes {
				return s[:MaxFormattedActualBytes] + "..."
			}
			return s
		}
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, trimmed); err != nil {
		s := string(trimmed)
		if len(s) > MaxFormattedActualBytes {
			return s[:MaxFormattedActualBytes] + "..."
		}
		return s
	}
	s := buf.String()
	if len(s) > MaxFormattedActualBytes {
		return s[:MaxFormattedActualBytes] + "..."
	}
	return s
}

// ValidateExpectedCount checks that a verdict covers the exact expected number of test cases.
func ValidateExpectedCount(got, expected int) bool {
	return expected > 0 && got == expected
}

// BuildCaseResult builds a sanitized DebugCaseResult for a judge case.
func BuildCaseResult(c types.DebugJudgeCase, passed bool, actual, errMsg string) types.DebugCaseResult {
	res := types.DebugCaseResult{
		Index:    c.Index,
		Name:     c.Name,
		Passed:   passed,
		IsPublic: c.IsPublic,
	}
	if c.IsPublic {
		if len(bytes.TrimSpace(c.Expected)) > 0 {
			res.Expected = FormatActual(c.Expected)
		}
		res.Actual = actual
		res.Error = errMsg
	} else if !passed {
		res.Error = "Hidden test failed"
	}
	return res
}
