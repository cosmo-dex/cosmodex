package auth

import (
	"errors"
	"fmt"
	"strings"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

var (
	ErrMissingToken = errors.New("missing authentication token")
	ErrInvalidToken = errors.New("invalid or expired authentication token")
)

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
