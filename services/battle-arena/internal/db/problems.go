package db

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"sync"
	"time"

	"cosmodex/battle-arena/internal/types"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type cachedProblem struct {
	problem   *types.ProblemRecord
	expiresAt time.Time
}

type ProblemRepo struct {
	pool  *pgxpool.Pool
	mu    sync.RWMutex
	cache map[string]cachedProblem
	ttl   time.Duration
}

func NewProblemRepo(pool *pgxpool.Pool) *ProblemRepo {
	return &ProblemRepo{
		pool:  pool,
		cache: make(map[string]cachedProblem),
		ttl:   60 * time.Second,
	}
}

func (r *ProblemRepo) getCached(key string, now time.Time) (*types.ProblemRecord, bool) {
	r.mu.RLock()
	entry, ok := r.cache[key]
	r.mu.RUnlock()
	if ok && now.Before(entry.expiresAt) {
		return entry.problem, true
	}
	return nil, false
}

func (r *ProblemRepo) setCached(key string, rec *types.ProblemRecord, now time.Time) {
	r.mu.Lock()
	r.cache[key] = cachedProblem{problem: rec, expiresAt: now.Add(r.ttl)}
	r.mu.Unlock()
}

// GetDebugVariant loads one (problem_id, language) variant and its shared battle_debug_cases suite.
// When language is empty, it selects the first active variant for backward-compatible callers.
func (r *ProblemRepo) GetDebugVariant(ctx context.Context, problemID, language string) (*types.ProblemRecord, error) {
	lang := strings.ToLower(strings.TrimSpace(language))
	cacheKey := "debug:" + problemID + ":" + lang
	now := time.Now()
	if cached, ok := r.getCached(cacheKey, now); ok {
		return cached, nil
	}

	const variantSQL = `
		SELECT
			p.id::text, p.title, COALESCE(NULLIF(v.description, ''), p.description) AS description, p.difficulty, p.problem_type,
			(p.is_active AND v.is_active) AS is_active,
			p.base_points, COALESCE(p.tags_json, '[]'::jsonb),
			v.id::text, v.language, v.filename, v.starter_code,
			v.worker_filename, v.worker_code, v.error_log,
			COALESCE(v.symptoms_json, '[]'::jsonb),
			COALESCE(v.public_examples_json, '[]'::jsonb),
			v.baseline_passed, v.bug_count, v.time_limit_sec, v.memory_limit_mb
		FROM battle_problems p
		JOIN battle_problem_variants v ON v.problem_id = p.id
		WHERE p.id = $1::uuid
		  AND p.problem_type = 'debug'
		  AND ($2 = '' OR v.language = $2)
		ORDER BY v.is_active DESC, v.language ASC
		LIMIT 1
	`

	var (
		rec             types.ProblemRecord
		tagsBytes       []byte
		variantID       string
		variantLang     string
		filename        string
		starterCode     string
		workerFilename  string
		workerCode      string
		errorLog        string
		symptomsBytes   []byte
		examplesBytes   []byte
		baselinePassed  int
		bugCount        int
	)

	err := r.pool.QueryRow(ctx, variantSQL, problemID, lang).Scan(
		&rec.ID,
		&rec.Title,
		&rec.Description,
		&rec.Difficulty,
		&rec.ProblemType,
		&rec.IsActive,
		&rec.BasePoints,
		&tagsBytes,
		&variantID,
		&variantLang,
		&filename,
		&starterCode,
		&workerFilename,
		&workerCode,
		&errorLog,
		&symptomsBytes,
		&examplesBytes,
		&baselinePassed,
		&bugCount,
		&rec.TimeLimitSec,
		&rec.MemoryLimitMb,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}

	const casesSQL = `
		SELECT sort_order, name, action, input_json, expected_json, tolerance, is_public
		FROM battle_debug_cases
		WHERE problem_id = $1::uuid
		ORDER BY sort_order ASC
	`
	rows, err := r.pool.Query(ctx, casesSQL, problemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	judgeCases := []types.DebugJudgeCase{}
	for rows.Next() {
		var c types.DebugJudgeCase
		if err := rows.Scan(&c.Index, &c.Name, &c.Action, &c.Input, &c.Expected, &c.Tolerance, &c.IsPublic); err != nil {
			return nil, err
		}
		judgeCases = append(judgeCases, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	var tags []string
	if len(tagsBytes) > 0 {
		_ = json.Unmarshal(tagsBytes, &tags)
	}
	if tags == nil {
		tags = []string{}
	}

	var symptoms []string
	if len(symptomsBytes) > 0 {
		_ = json.Unmarshal(symptomsBytes, &symptoms)
	}
	if symptoms == nil {
		symptoms = []string{}
	}

	var examples []types.PublicExampleJSON
	if len(examplesBytes) > 0 {
		_ = json.Unmarshal(examplesBytes, &examples)
	}

	publicCases := make([]types.PublicTestCase, 0, len(examples))
	for _, ex := range examples {
		publicCases = append(publicCases, types.PublicTestCase{
			ID:        fmt.Sprintf("%s-%d", variantID, ex.Index),
			ProblemID: rec.ID,
			Name:      ex.Name,
			Input:     ex.Input,
			Expected:  ex.Expected,
			IsPublic:  true,
		})
	}

	langCopy := variantLang
	rec.VariantID = variantID
	rec.Language = &langCopy
	rec.Tags = tags
	rec.StarterCodes = map[string]string{variantLang: starterCode}
	rec.DebugConfig = &types.DebugProblemConfig{
		Filename:       filename,
		ErrorLog:       errorLog,
		Symptoms:       symptoms,
		BaselinePassed: baselinePassed,
		BugCount:       bugCount,
		Judge: types.DebugJudgeConfig{
			WorkerFilename: workerFilename,
			WorkerTemplate: workerCode,
			Cases:          judgeCases,
		},
	}
	rec.SanitizedDebug = &types.SanitizedDebugConfig{
		Filename:       filename,
		ErrorLog:       errorLog,
		Symptoms:       symptoms,
		BaselinePassed: baselinePassed,
		BugCount:       bugCount,
	}
	rec.TestCases = publicCases
	rec.TotalTestCount = len(judgeCases)

	r.setCached(cacheKey, &rec, now)
	if lang == "" {
		r.setCached("debug:"+problemID+":"+variantLang, &rec, now)
	}
	return &rec, nil
}

// GetProblemByID loads a code battle problem, or delegates to GetDebugVariant when the ID refers to a debug problem.
func (r *ProblemRepo) GetProblemByID(ctx context.Context, id string) (*types.ProblemRecord, error) {
	now := time.Now()
	if cached, ok := r.getCached(id, now); ok {
		return cached, nil
	}

	const probSQL = `
		SELECT id::text, title, description, difficulty, problem_type, language, is_active,
		       base_points, time_limit_sec, memory_limit_mb,
		       COALESCE(starter_codes_json, '{}'::jsonb),
		       COALESCE(tags_json, '[]'::jsonb)
		FROM battle_problems
		WHERE id = $1::uuid
		LIMIT 1
	`

	var rec types.ProblemRecord
	var starterBytes, tagsBytes []byte
	err := r.pool.QueryRow(ctx, probSQL, id).Scan(
		&rec.ID,
		&rec.Title,
		&rec.Description,
		&rec.Difficulty,
		&rec.ProblemType,
		&rec.Language,
		&rec.IsActive,
		&rec.BasePoints,
		&rec.TimeLimitSec,
		&rec.MemoryLimitMb,
		&starterBytes,
		&tagsBytes,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}

	if rec.ProblemType == "debug" {
		return r.GetDebugVariant(ctx, id, "")
	}

	if len(starterBytes) > 0 {
		_ = json.Unmarshal(starterBytes, &rec.StarterCodes)
	}
	if rec.StarterCodes == nil {
		rec.StarterCodes = map[string]string{}
	}
	if len(tagsBytes) > 0 {
		_ = json.Unmarshal(tagsBytes, &rec.Tags)
	}
	if rec.Tags == nil {
		rec.Tags = []string{}
	}

	const tcSQL = `
		SELECT id::text, problem_id::text, input, expected, is_public
		FROM battle_test_cases
		WHERE problem_id = $1::uuid AND is_public = true
		ORDER BY id ASC
	`
	rows, err := r.pool.Query(ctx, tcSQL, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	rec.TestCases = []types.PublicTestCase{}
	for rows.Next() {
		var tc types.PublicTestCase
		if err := rows.Scan(&tc.ID, &tc.ProblemID, &tc.Input, &tc.Expected, &tc.IsPublic); err != nil {
			return nil, err
		}
		rec.TestCases = append(rec.TestCases, tc)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	_ = r.pool.QueryRow(ctx, `SELECT COUNT(*) FROM battle_test_cases WHERE problem_id = $1::uuid`, id).Scan(&rec.TotalTestCount)

	r.setCached(id, &rec, now)
	return &rec, nil
}

// PickDebugProblem selects a random active (problem_id, language) variant for the requested language ("any" matches all).
func (r *ProblemRepo) PickDebugProblem(ctx context.Context, language string) (*types.ProblemRecord, error) {
	lang := strings.ToLower(strings.TrimSpace(language))
	if lang == "any" {
		lang = ""
	}

	const pickSQL = `
		SELECT v.problem_id::text, v.language
		FROM battle_problem_variants v
		JOIN battle_problems p ON p.id = v.problem_id
		WHERE p.problem_type = 'debug'
		  AND p.is_active = true
		  AND v.is_active = true
		  AND ($1 = '' OR v.language = $1)
	`
	rows, err := r.pool.Query(ctx, pickSQL, lang)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type variantPick struct {
		problemID string
		language  string
	}
	var picks []variantPick
	for rows.Next() {
		var vp variantPick
		if scanErr := rows.Scan(&vp.problemID, &vp.language); scanErr != nil {
			return nil, scanErr
		}
		picks = append(picks, vp)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(picks) == 0 {
		return nil, nil
	}

	idxBig, err := rand.Int(rand.Reader, big.NewInt(int64(len(picks))))
	idx := 0
	if err == nil {
		idx = int(idxBig.Int64())
	}

	chosen := picks[idx]
	return r.GetDebugVariant(ctx, chosen.problemID, chosen.language)
}
