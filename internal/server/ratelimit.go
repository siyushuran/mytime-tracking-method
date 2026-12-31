package server

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// rateLimiter 登录/注册的固定窗口限流。
//
// 无限流时 bcrypt 校验可以被无限次尝试，6 位密码的账号在 NAS 暴露到公网后
// 会被在线爆破。这里只做单进程内存限流：单实例部署足够，多副本需要外部存储。
//
// 两条独立配额：
//   - per-IP：挡住来自同一来源的批量尝试（换账号也不行）。
//   - per-account：挡住分布式来源针对单个账号的尝试（换 IP 也不行）。
//
// 成功登录会清空该账号的失败计数，避免用户输错几次后被自己的历史失败锁住。
type rateLimiter struct {
	mu      sync.Mutex
	entries map[string]*window
}

type window struct {
	count int
	reset time.Time
}

func newRateLimiter() *rateLimiter {
	return &rateLimiter{entries: map[string]*window{}}
}

// allow 记一次尝试并返回是否放行。limit 次/窗口内放行。
func (l *rateLimiter) allow(key string, limit int, d time.Duration) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.entries[key]
	if w == nil || now.After(w.reset) {
		l.entries[key] = &window{count: 1, reset: now.Add(d)}
		return true
	}
	if w.count >= limit {
		return false
	}
	w.count++
	return true
}

// reset 清空某个 key 的计数（登录成功后调用）。
func (l *rateLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, key)
}

// prune 清理过期条目，避免 map 随来源数量无限增长。
// 只在条目数明显偏多时调用，摊销开销。
func (l *rateLimiter) prune() {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.entries) < 1024 {
		return
	}
	for k, w := range l.entries {
		if now.After(w.reset) {
			delete(l.entries, k)
		}
	}
}

// 配额：来源 IP 每 5 分钟 20 次，账号每 5 分钟 8 次。
// 账号配额更紧（bcrypt 单次约 60ms，8 次已占用约半秒 CPU）。
const (
	ipLimit      = 20
	accountLimit = 8
	limitWindow  = 5 * time.Minute
)

// clientIP 取来源 IP。反代场景下优先用 X-Forwarded-For 的第一段，
// 取不到再退回 RemoteAddr（去掉端口）。
func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if i := strings.IndexByte(xff, ','); i > 0 {
			xff = xff[:i]
		}
		if ip := strings.TrimSpace(xff); ip != "" {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
