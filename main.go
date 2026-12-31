// mytime —— 个人柳比歇夫时间记录工具服务端。
// 单二进制：API + 内嵌前端，SQLite 存 NAS 数据卷。
package main

import (
	"crypto/rand"
	"encoding/hex"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // 内嵌时区库：极简镜像里没有 tzdata 也能按 TZ 正确解析时间

	"mytime/internal/auth"
	"mytime/internal/server"
	"mytime/internal/store"
	"mytime/internal/webui"
)

func env(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

// weakSecrets 是曾经随仓库分发的占位值。docker-compose 曾用 `:-please-change-me`
// 作为默认值，未建 .env 的用户直接 `compose up` 就会用一个公开常量签发令牌，
// 任何人可伪造任意 uid 的 JWT 读写全部数据。这类值必须 fail-fast，不能只告警。
var weakSecrets = map[string]bool{
	"please-change-me": true,
	"changeme":         true,
	"change-me":        true,
	"secret":           true,
	"mytime":           true,
}

const passwordAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"

func randomPassword(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	for i := range buf {
		buf[i] = passwordAlphabet[int(buf[i])%len(passwordAlphabet)]
	}
	return string(buf), nil
}

// resetPassword 离线重置密码：忘记密码时在 NAS 上直接运行，不需要旧密码。
// 推进 token_ver，旧会话全部失效；未提供新密码时生成随机密码并打印一次。
func resetPassword(dataDir, username, newPw string) error {
	username = strings.TrimSpace(username)
	if username == "" {
		return fmt.Errorf("用户名不能为空")
	}
	st, err := store.Open(filepath.Join(dataDir, "mytime.db"))
	if err != nil {
		return err
	}
	defer st.Close()
	u, err := st.UserByName(username)
	if err != nil {
		return fmt.Errorf("用户 %q 不存在: %w", username, err)
	}
	generated := false
	if newPw == "" {
		newPw, err = randomPassword(14)
		if err != nil {
			return err
		}
		generated = true
	} else if len(newPw) < 6 {
		return fmt.Errorf("新密码至少 6 位")
	}
	hash, err := auth.HashPassword(newPw)
	if err != nil {
		return err
	}
	if err := st.UpdatePassword(u.ID, hash); err != nil {
		return err
	}
	if generated {
		fmt.Printf("用户 %s 的密码已重置。新密码（仅显示这一次）:\n%s\n", u.Username, newPw)
	} else {
		fmt.Printf("用户 %s 的密码已重置。\n", u.Username)
	}
	return nil
}

func main() {
	resetUser := flag.String("reset-password", "", "离线重置指定用户名的密码并退出（未设置 NEW_PASSWORD 时生成随机密码）")
	flag.Parse()

	dataDir := env("DATA_DIR", "./data")
	if *resetUser != "" {
		if err := resetPassword(dataDir, *resetUser, os.Getenv("NEW_PASSWORD")); err != nil {
			log.Fatalf("重置密码失败: %v", err)
		}
		return
	}
	addr := env("ADDR", ":8080")
	secret := os.Getenv("JWT_SECRET")
	if secret == "" {
		// 未配置时随机生成：重启后登录态失效，但数据不受影响。
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		secret = hex.EncodeToString(b)
		log.Println("[warn] JWT_SECRET 未设置，已随机生成（重启后需重新登录）")
	} else if weakSecrets[strings.ToLower(strings.TrimSpace(secret))] {
		log.Fatalf("JWT_SECRET 使用了公开的占位值 %q，拒绝启动。"+
			"请生成随机密钥后写入 .env：echo \"JWT_SECRET=$(openssl rand -hex 32)\" > .env", secret)
	}

	st, err := store.Open(filepath.Join(dataDir, "mytime.db"))
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	defer st.Close()

	static, err := webui.FS()
	if err != nil {
		log.Fatalf("static fs: %v", err)
	}

	backupDir := filepath.Join(dataDir, "backups")
	keep := 30
	if v := strings.TrimSpace(os.Getenv("BACKUP_KEEP")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			log.Fatalf("BACKUP_KEEP 必须是非负整数，当前 %q", v)
		}
		keep = n
	}
	if keep > 0 {
		stopBackup := st.BackupLoop(backupDir, 24*time.Hour, keep)
		defer stopBackup()
	}

	srv := &http.Server{
		Addr:              addr,
		Handler:           server.New(st, server.Config{Secret: []byte(secret), AllowRegister: os.Getenv("ALLOW_REGISTER") == "true", Static: static, BackupDir: backupDir}),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	log.Printf("mytime listening on %s (data: %s)", addr, dataDir)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatalf("listen: %v", err)
	}
}
