package auth

import (
	"errors"
	"fmt"
	"strings"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

var (
	ErrMissingToken  = errors.New("missing authentication token")
	ErrInvalidToken  = errors.New("invalid or expired authentication token")
	ErrWeakJWTSecret = errors.New("JWT_SECRET must be set to a non-placeholder value of at least 32 characters in production")
)

var insecurePlaceholderSecrets = map[string]bool{
	"secret":                                      true,
	"replace-with-at-least-32-char-shared-jwt-secret": true,
	"dev-only-insecure-jwt-secret-change-me":      true,
}

// ValidateJWTSecret enforces strong non-placeholder JWT secrets in production while allowing
// the local dev fallback matching /api/battle/token when isProd is false.
func ValidateJWTSecret(raw string, isProd bool) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if !isProd {
		if trimmed == "" {
			return "secret", nil
		}
		return trimmed, nil
	}
	if len(trimmed) < 32 || insecurePlaceholderSecrets[strings.ToLower(trimmed)] {
		return "", ErrWeakJWTSecret
	}
	return trimmed, nil
}

type Claims struct {
	UserID   string `json:"userId"`
	Username string `json:"username"`
	Role     string `json:"role"`
	jwt.RegisteredClaims
}

// VerifyToken validates HS256 JWT tokens minted by Next.js /api/battle/token.
func VerifyToken(rawToken string, secret string) (*Claims, error) {
	tokenStr := strings.TrimSpace(strings.TrimPrefix(rawToken, "Bearer "))
	if tokenStr == "" {
		return nil, ErrMissingToken
	}
	if secret == "" {
		return nil, errors.New("JWT secret is not configured")
	}

	claims := &Claims{}
	parsed, err := jwt.ParseWithClaims(
		tokenStr,
		claims,
		func(t *jwt.Token) (any, error) {
			if t.Method.Alg() != jwt.SigningMethodHS256.Alg() {
				return nil, fmt.Errorf("unexpected signing method: %s", t.Method.Alg())
			}
			return []byte(secret), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
	)
	if err != nil || !parsed.Valid {
		return nil, ErrInvalidToken
	}

	if _, err := uuid.Parse(strings.TrimSpace(claims.UserID)); err != nil {
		return nil, ErrInvalidToken
	}
	claims.Username = strings.TrimSpace(claims.Username)
	if claims.Username == "" {
		return nil, ErrInvalidToken
	}
	if strings.TrimSpace(claims.Role) == "" {
		claims.Role = "student"
	}

	return claims, nil
}
