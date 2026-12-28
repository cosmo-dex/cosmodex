package db

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"cosmodex/battle-arena/internal/elo"
	"cosmodex/battle-arena/internal/types"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrEventNotFound      = errors.New("event not found")
	ErrEventInactive      = errors.New("event battle arena is not active")
	ErrEventNotRegistered = errors.New("you must register for this event before queueing")
)

type UserDebugProfile struct {
	UserID   string
	Username string
	Avatar   *string
	DebugElo int
}

type MatchCreateParams struct {
	MatchID   string
	EventID   *string
	ProblemID string
	VariantID *string
	Language  string
	Player1ID string
	Player2ID string
	Metadata  map[string]any
}

type SubmissionCreateParams struct {
	UserID      string
	ProblemID   string
	MatchID     string
	Code        string
	Language    string
	Status      string
	PassedCount int
	TotalCount  int
}

type MatchSettleParams struct {
	MatchID     string
	EventID     *string
	Player1ID   string
	Player2ID   string
	WinnerID    *string
	Player1Pts  int
	Player2Pts  int
	Metadata    map[string]any
	UpdateStats bool
	EloUpdates  map[string]*types.EloUpdate
	XPUpdates   map[string]*types.XpUpdate
}

type MatchRepo struct {
	pool *pgxpool.Pool
}

func NewMatchRepo(pool *pgxpool.Pool) *MatchRepo {
	return &MatchRepo{pool: pool}
}

func (r *MatchRepo) GetUserDebugProfile(ctx context.Context, userID string) (*UserDebugProfile, error) {
	const sql = `
		SELECT u.id::text, u.username, u.avatar_url, COALESCE(s.debug_elo_rating, 1000)
		FROM users u
		LEFT JOIN battle_user_stats s ON s.user_id = u.id
		WHERE u.id = $1::uuid
		LIMIT 1
	`
	var p UserDebugProfile
	err := r.pool.QueryRow(ctx, sql, userID).Scan(&p.UserID, &p.Username, &p.Avatar, &p.DebugElo)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

func (r *MatchRepo) IsUserRegisteredForEvent(ctx context.Context, eventID, userID string) error {
	const sql = `
		SELECT e.status,
		       EXISTS (
		         SELECT 1 FROM event_registrations er
		         WHERE er.event_id = e.id AND er.user_id = $2::uuid AND er.status = 'registered'
		       ) AS registered
		FROM events e
		WHERE e.id = $1::uuid
		LIMIT 1
	`
	var status string
	var registered bool
	err := r.pool.QueryRow(ctx, sql, eventID, userID).Scan(&status, &registered)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrEventNotFound
		}
		return err
	}
	if status == "draft" || status == "cancelled" {
		return ErrEventInactive
	}
	if !registered {
		return ErrEventNotRegistered
	}
	return nil
}

func (r *MatchRepo) CreateMatch(ctx context.Context, p MatchCreateParams) error {
	metaBytes, _ := json.Marshal(p.Metadata)
	if len(metaBytes) == 0 {
		metaBytes = []byte("{}")
	}

	const sql = `
		INSERT INTO battle_matches (
			id, event_id, problem_id, variant_id, mode, language, player1_id, player2_id,
			status, started_at, player1_score, player2_score, metadata_json
		) VALUES (
			$1::uuid, $2::uuid, $3::uuid, $4::uuid, 'debug', $5, $6::uuid, $7::uuid,
			'IN_PROGRESS', NOW(), 0, 0, $8::jsonb
		)
	`
	_, err := r.pool.Exec(ctx, sql, p.MatchID, p.EventID, p.ProblemID, p.VariantID, p.Language, p.Player1ID, p.Player2ID, metaBytes)
	return err
}

func (r *MatchRepo) RecordSubmission(ctx context.Context, p SubmissionCreateParams) error {
	const sql = `
		INSERT INTO battle_submissions (
			user_id, problem_id, match_id, code, language, status, passed_count, total_count
		) VALUES (
			$1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8
		)
	`
	_, err := r.pool.Exec(ctx, sql, p.UserID, p.ProblemID, p.MatchID, p.Code, p.Language, p.Status, p.PassedCount, p.TotalCount)
	return err
}

// SettleMatch atomically completes a battle_matches row and applies ELO + XP settlement.
func (r *MatchRepo) SettleMatch(ctx context.Context, p MatchSettleParams) (bool, error) {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	metaBytes, _ := json.Marshal(p.Metadata)
	if len(metaBytes) == 0 {
		metaBytes = []byte("{}")
	}

	const updateMatchSQL = `
		UPDATE battle_matches
		SET status = 'COMPLETED',
		    winner_id = $2::uuid,
		    ended_at = NOW(),
		    player1_score = $3,
		    player2_score = $4,
		    metadata_json = $5::jsonb
		WHERE id = $1::uuid AND status <> 'COMPLETED'
	`
	tag, err := tx.Exec(ctx, updateMatchSQL, p.MatchID, p.WinnerID, p.Player1Pts, p.Player2Pts, metaBytes)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}

	if p.UpdateStats && p.EventID == nil && p.EloUpdates != nil {
		for _, uid := range []string{p.Player1ID, p.Player2ID} {
			upd, ok := p.EloUpdates[uid]
			if !ok || upd == nil {
				continue
			}
			winInc, lossInc, drawInc := 0, 0, 0
			if p.WinnerID == nil {
				drawInc = 1
			} else if *p.WinnerID == uid {
				winInc = 1
			} else {
				lossInc = 1
			}

			const upsertStatsSQL = `
				INSERT INTO battle_user_stats (
					user_id, elo_rating, mcq_elo_rating, debug_elo_rating, wins, losses, draws, updated_at
				) VALUES (
					$1::uuid, $2, $2, $3, $4, $5, $6, NOW()
				)
				ON CONFLICT (user_id) DO UPDATE SET
					debug_elo_rating = EXCLUDED.debug_elo_rating,
					wins = battle_user_stats.wins + EXCLUDED.wins,
					losses = battle_user_stats.losses + EXCLUDED.losses,
					draws = battle_user_stats.draws + EXCLUDED.draws,
					updated_at = NOW()
			`
			if _, err := tx.Exec(ctx, upsertStatsSQL, uid, elo.DefaultRating, upd.NewElo, winInc, lossInc, drawInc); err != nil {
				return false, fmt.Errorf("failed upserting battle_user_stats for %s: %w", uid, err)
			}
		}
	}

	for _, uid := range []string{p.Player1ID, p.Player2ID} {
		xpUpd, ok := p.XPUpdates[uid]
		if !ok || xpUpd == nil || xpUpd.Awarded <= 0 {
			continue
		}
		var newTotal int
		err := tx.QueryRow(ctx, `
			UPDATE users
			SET xp_total = COALESCE(xp_total, 0) + $2
			WHERE id = $1::uuid
			RETURNING COALESCE(xp_total, 0)
		`, uid, xpUpd.Awarded).Scan(&newTotal)
		if err != nil {
			return false, fmt.Errorf("failed updating xp_total for %s: %w", uid, err)
		}
		xpUpd.TotalXp = newTotal
	}

	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	return true, nil
}
