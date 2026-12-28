package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func signTestToken(t *testing.T, claims Claims, secret string, method jwt.SigningMethod) string {
	t.Helper()
	tok := jwt.NewWithClaims(method, claims)
	if method == jwt.SigningMethodNone {
		signed, err := tok.SignedString(jwt.UnsafeAllowNoneSignatureType)
		if err != nil {
			t.Fatalf("failed signing none token: %v", err)
		}
		return signed
	}
	signed, err := tok.SignedString([]byte(secret))
	if err != nil {
		t.Fatalf("failed signing token: %v", err)
	}
	return signed
}

func TestVerifyTokenValidAndInvalidCases(t *testing.T) {
	secret := "test-super-secret-at-least-32-bytes"
	uid := uuid.NewString()

	validTok := signTestToken(t, Claims{
		UserID:   uid,
		Username: "cadet_alpha",
		Role:     "student",
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	}, secret, jwt.SigningMethodHS256)

	got, err := VerifyToken(validTok, secret)
	if err != nil {
		t.Fatalf("expected valid token, got error: %v", err)
	}
	if got.UserID != uid || got.Username != "cadet_alpha" {
		t.Fatalf("unexpected claims: %+v", got)
	}

	expiredTok := signTestToken(t, Claims{
		UserID:   uid,
		Username: "cadet_alpha",
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(-time.Minute)),
		},
	}, secret, jwt.SigningMethodHS256)
	if _, err := VerifyToken(expiredTok, secret); err == nil {
		t.Fatalf("expected expired token error")
	}

	if _, err := VerifyToken(validTok, "wrong-secret"); err == nil {
		t.Fatalf("expected wrong secret error")
	}

	noneTok := signTestToken(t, Claims{
		UserID:   uid,
		Username: "cadet_alpha",
	}, secret, jwt.SigningMethodNone)
	if _, err := VerifyToken(noneTok, secret); err == nil {
		t.Fatalf("expected alg=none rejection")
	}

	if _, err := VerifyToken("", secret); err == nil {
		t.Fatalf("expected empty token rejection")
	}
}

func TestValidateJWTSecret(t *testing.T) {
	valid := "a-strong-random-production-secret-123456"
	got, err := ValidateJWTSecret(valid, true)
	if err != nil || got != valid {
		t.Fatalf("expected valid prod secret accepted, got %q err=%v", got, err)
	}

	for _, bad := range []string{
		"",
		"short-secret",
		"secret",
		"replace-with-at-least-32-char-shared-jwt-secret",
		"dev-only-insecure-jwt-secret-change-me",
	} {
		if _, err := ValidateJWTSecret(bad, true); err == nil {
			t.Fatalf("expected prod secret %q to be rejected", bad)
		}
	}

	devFallback, err := ValidateJWTSecret("", false)
	if err != nil || devFallback != "secret" {
		t.Fatalf("expected dev fallback 'secret', got %q err=%v", devFallback, err)
	}
}
