package elo

import (
	"context"
	"fmt"
	"math"
	"time"

	"cosmodex/battle-arena/internal/types"
	"github.com/redis/go-redis/v9"
)

const (
	DefaultRating        = 1000
	MinRating            = 100
	KFactor              = 32.0
	DailyXPCap           = 300
	MaxPairRewardedDaily = 2
)

// CalculateElo computes symmetric K=32 Elo updates for a 1v1 match outcome
// (p1Outcome: 1.0 = p1 win, 0.5 = draw, 0.0 = p1 loss).
func CalculateElo(p1Elo, p2Elo int, p1Outcome float64) (types.EloUpdate, types.EloUpdate) {
	if p1Elo <= 0 {
		p1Elo = DefaultRating
	}
	if p2Elo <= 0 {
		p2Elo = DefaultRating
	}

	expected1 := 1.0 / (1.0 + math.Pow(10.0, float64(p2Elo-p1Elo)/400.0))
	expected2 := 1.0 - expected1

	rawDelta1 := int(math.Round(KFactor * (p1Outcome - expected1)))
	rawDelta2 := int(math.Round(KFactor * ((1.0 - p1Outcome) - expected2)))

	new1 := max(MinRating, p1Elo+rawDelta1)
	new2 := max(MinRating, p2Elo+rawDelta2)

	return types.EloUpdate{
			OldElo: p1Elo,
			NewElo: new1,
			Delta:  new1 - p1Elo,
		},
		types.EloUpdate{
			OldElo: p2Elo,
			NewElo: new2,
			Delta:  new2 - p2Elo,
		}
}

type MatchOutcomeInput struct {
	WinnerID      *string
	P1ID          string
	P2ID          string
	Reason        string
	ElapsedSec    int
	P1Fixes       int
	P2Fixes       int
	P1SolvedAtSec *int
	P2SolvedAtSec *int
}

// IsRatedMatch returns true if the match produced genuine play rather than a zero-fix abort.
func IsRatedMatch(in MatchOutcomeInput) bool {
	if in.Reason == "abandoned" {
		return false
	}
	if in.WinnerID == nil {
		// Timeout draw with 0 improvements on both sides -> no-contest draw (no rating/XP farm).
		return in.P1Fixes > 0 || in.P2Fixes > 0
	}
	if in.Reason == "solved" || in.Reason == "opponent_eliminated" {
		return true
	}
	if in.Reason == "timeout" {
		return in.P1Fixes > 0 || in.P2Fixes > 0
	}
	if in.Reason == "opponent_forfeit" || in.Reason == "opponent_disconnect" {
		return in.ElapsedSec >= 30 || in.P1Fixes > 0 || in.P2Fixes > 0
	}
	return false
}

// ComputeBaseXP computes raw platform XP before Redis daily/pair caps are applied.
func ComputeBaseXP(in MatchOutcomeInput) (int, int) {
	if !IsRatedMatch(in) {
		return 0, 0
	}

	if in.WinnerID == nil {
		p1XP, p2XP := 0, 0
		if in.P1Fixes > 0 {
			p1XP = 25
		}
		if in.P2Fixes > 0 {
			p2XP = 25
		}
		return p1XP, p2XP
	}

	scoreSide := func(isWinner bool, fixes int, solvedAt *int) int {
		if isWinner {
			if in.Reason == "solved" {
				xp := 100
				if solvedAt != nil && *solvedAt < 300 {
					xp += 25
				}
				return xp
			}
			if fixes > 0 || in.ElapsedSec >= 30 {
				return 60
			}
			return 0
		}
		if fixes > 0 {
			return 15
		}
		return 0
	}

	p1Won := *in.WinnerID == in.P1ID
	return scoreSide(p1Won, in.P1Fixes, in.P1SolvedAtSec),
		scoreSide(!p1Won, in.P2Fixes, in.P2SolvedAtSec)
}

// ApplyAntiFarmCaps enforces per-pair 24h limits and per-user daily XP limits in Redis.
func ApplyAntiFarmCaps(ctx context.Context, rdb *redis.Client, now time.Time, p1ID, p2ID string, base1, base2 int) (int, int) {
	if rdb == nil || (base1 <= 0 && base2 <= 0) {
		return base1, base2
	}

	day := now.UTC().Format("2006-01-02")
	minID, maxID := p1ID, p2ID
	if minID > maxID {
		minID, maxID = maxID, minID
	}

	pairKey := fmt.Sprintf("debug:xp:pair:%s:%s:%s", minID, maxID, day)
	pairCount, err := rdb.Incr(ctx, pairKey).Result()
	if err == nil {
		if pairCount == 1 {
			_ = rdb.Expire(ctx, pairKey, 24*time.Hour).Err()
		}
		if pairCount > MaxPairRewardedDaily {
			return 0, 0
		}
	}

	claimDaily := func(uid string, requested int) int {
		if requested <= 0 {
			return 0
		}
		userKey := fmt.Sprintf("debug:xp:daily:%s:%s", uid, day)
		used, err := rdb.Get(ctx, userKey).Int()
		if err != nil && err != redis.Nil {
			return requested
		}
		remaining := max(0, DailyXPCap-used)
		granted := min(requested, remaining)
		if granted > 0 {
			newTotal, err := rdb.IncrBy(ctx, userKey, int64(granted)).Result()
			if err == nil && newTotal == int64(granted) {
				_ = rdb.Expire(ctx, userKey, 26*time.Hour).Err()
			}
		}
		return granted
	}

	return claimDaily(p1ID, base1), claimDaily(p2ID, base2)
}
