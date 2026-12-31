// Package auth 提供密码哈希与 HMAC-SHA256 JWT（无第三方 JWT 依赖，保持镜像轻量）。
package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// HashPassword 生成密码哈希。
func HashPassword(pw string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost)
	return string(b), err
}

// CheckPassword 校验密码。
func CheckPassword(hash, pw string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(pw)) == nil
}

// Claims JWT 载荷。
type Claims struct {
	UID int64  `json:"uid"`
	Sub string `json:"sub"`
	Exp int64  `json:"exp"`
	// Ver 令牌版本，与 users.token_ver 对应。改密码后版本推进，旧令牌立即失效；
	// 缺省 0 兼容本版本之前签发的令牌（此时库里的 token_ver 也还是 0）。
	Ver int64 `json:"ver,omitempty"`
}

// ErrInvalidToken 令牌无效或过期。
var ErrInvalidToken = errors.New("invalid token")

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// Sign 签发令牌。ver 为用户当前的令牌版本。
func Sign(secret []byte, uid int64, username string, ver int64, ttl time.Duration) (string, error) {
	head := b64([]byte(`{"alg":"HS256","typ":"JWT"}`))
	body, err := json.Marshal(Claims{UID: uid, Sub: username, Exp: time.Now().Add(ttl).Unix(), Ver: ver})
	if err != nil {
		return "", err
	}
	payload := head + "." + b64(body)
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(payload))
	return payload + "." + b64(mac.Sum(nil)), nil
}

// Verify 校验令牌。
func Verify(secret []byte, token string) (*Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, ErrInvalidToken
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	want := b64(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(want), []byte(parts[2])) != 1 {
		return nil, ErrInvalidToken
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrInvalidToken
	}
	var c Claims
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, ErrInvalidToken
	}
	if time.Now().Unix() > c.Exp {
		return nil, ErrInvalidToken
	}
	return &c, nil
}
