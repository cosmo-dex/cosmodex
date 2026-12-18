package elo

import "testing"

func TestCalculateEloEqualAndUpset(t *testing.T) {
	u1, u2 := CalculateElo(1000, 1000, 1.0)
	if u1.Delta != 16 || u1.NewElo != 1016 {
		t.Fatalf("unexpected win update: %+v", u1)
	}
	if u2.Delta != -16 || u2.NewElo != 984 {
		t.Fatalf("unexpected loss update: %+v", u2)
	}

	d1, d2 := CalculateElo(1000, 1000, 0.5)
	if d1.Delta != 0 || d2.Delta != 0 {
		t.Fatalf("expected 0 delta on equal draw: %+v %+v", d1, d2)
	}

	floor1, _ := CalculateElo(105, 1600, 0.0)
	if floor1.NewElo < MinRating {
		t.Fatalf("expected floor at %d, got %d", MinRating, floor1.NewElo)
	}
}

func TestComputeBaseXPAntiFarm(t *testing.T) {
	// Zero-fix draw must yield 0 XP.
	z1, z2 := ComputeBaseXP(MatchOutcomeInput{
		WinnerID:   nil,
		P1ID:       "p1",
		P2ID:       "p2",
		Reason:     "timeout",
		ElapsedSec: 600,
		P1Fixes:    0,
		P2Fixes:    0,
	})
	if z1 != 0 || z2 != 0 {
		t.Fatalf("expected 0 XP for inactive draw, got %d, %d", z1, z2)
	}

	// Fast solve under 300s gets speed bonus; loser with fixes gets 15 XP.
	winner := "p1"
	solvedAt := 180
	s1, s2 := ComputeBaseXP(MatchOutcomeInput{
		WinnerID:      &winner,
		P1ID:          "p1",
		P2ID:          "p2",
		Reason:        "solved",
		ElapsedSec:    180,
		P1Fixes:       3,
		P2Fixes:       1,
		P1SolvedAtSec: &solvedAt,
	})
	if s1 != 125 || s2 != 15 {
		t.Fatalf("expected 125/15 XP, got %d/%d", s1, s2)
	}

	// Instant <30s forfeit with 0 fixes yields 0 XP (unrated).
	f1, f2 := ComputeBaseXP(MatchOutcomeInput{
		WinnerID:   &winner,
		P1ID:       "p1",
		P2ID:       "p2",
		Reason:     "opponent_forfeit",
		ElapsedSec: 5,
		P1Fixes:    0,
		P2Fixes:    0,
	})
	if f1 != 0 || f2 != 0 {
		t.Fatalf("expected 0 XP on <30s 0-fix forfeit, got %d/%d", f1, f2)
	}

	// Mutual abandonment must remain unrated even with prior fixes.
	a1, a2 := ComputeBaseXP(MatchOutcomeInput{
		WinnerID:   nil,
		P1ID:       "p1",
		P2ID:       "p2",
		Reason:     "abandoned",
		ElapsedSec: 120,
		P1Fixes:    2,
		P2Fixes:    2,
	})
	if a1 != 0 || a2 != 0 {
		t.Fatalf("expected 0 XP for abandoned match, got %d/%d", a1, a2)
	}
}
