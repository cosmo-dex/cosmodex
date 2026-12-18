package db

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"math/big"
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

func (r *ProblemRepo) GetProblemByID(ctx context.Context, id string) (*types.ProblemRecord, error) {
	now := time.Now()
	r.mu.RLock()
	entry, ok := r.cache[id]
	r.mu.RUnlock()
	if ok && now.Before(entry.expiresAt) {
		return entry.problem, nil
	}

	const probSQL = `
		SELECT id::text, title, description, difficulty, problem_type, language, is_active,
		       base_points, time_limit_sec, memory_limit_mb,
		       COALESCE(starter_codes_json, '{}'::jsonb),
		       debug_config_json,
		       COALESCE(tags_json, '[]'::jsonb)
		FROM battle_problems
		WHERE id = $1::uuid
		LIMIT 1
	`

	var rec types.ProblemRecord
	var starterBytes, debugBytes, tagsBytes []byte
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
		&debugBytes,
		&tagsBytes,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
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
	if len(debugBytes) > 0 && string(debugBytes) != "null" {
		var dbg types.DebugProblemConfig
		if err := json.Unmarshal(debugBytes, &dbg); err == nil {
			rec.DebugConfig = &dbg
			rec.SanitizedDebug = &types.SanitizedDebugConfig{
				Filename:       dbg.Filename,
				ErrorLog:       dbg.ErrorLog,
				Symptoms:       dbg.Symptoms,
				BaselinePassed: dbg.BaselinePassed,
				BugCount:       dbg.BugCount,
			}
		}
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

	r.mu.Lock()
	r.cache[id] = cachedProblem{problem: &rec, expiresAt: now.Add(r.ttl)}
	r.mu.Unlock()

	return &rec, nil
}

// PickDebugProblem selects a random active debugging problem for the requested language ("any" matches all).
func (r *ProblemRepo) PickDebugProblem(ctx context.Context, language string) (*types.ProblemRecord, error) {
	var rows pgx.Rows
	var err error
	if language != "" && language != "any" {
		rows, err = r.pool.Query(ctx, `
			SELECT id::text
			FROM battle_problems
			WHERE problem_type = 'debug' AND is_active = true AND language = $1
		`, language)
	} else {
		rows, err = r.pool.Query(ctx, `
			SELECT id::text
			FROM battle_problems
			WHERE problem_type = 'debug' AND is_active = true
		`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var ids []string
	for rows.Next() {
		var id string
		if scanErr := rows.Scan(&id); scanErr != nil {
			return nil, scanErr
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, nil
	}

	idxBig, err := rand.Int(rand.Reader, big.NewInt(int64(len(ids))))
	idx := 0
	if err == nil {
		idx = int(idxBig.Int64())
	}

	return r.GetProblemByID(ctx, ids[idx])
}
