// mytime —— 个人柳比歇夫时间记录工具服务端。
// 单二进制：API + 内嵌前端，SQLite 存 NAS 数据卷。
package main

import (
	"crypto/rand"
	"encoding/hex"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	_ "time/tzdata" // 内嵌时区库：极简镜像里没有 tzdata 也能按 TZ 正确解析时间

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

func main() {
	dataDir := env("DATA_DIR", "./data")
	addr := env("ADDR", ":8080")
	secret := os.Getenv("JWT_SECRET")
	if secret == "" {
		// 未配置时随机生成：重启后登录态失效，但数据不受影响。
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		secret = hex.EncodeToString(b)
		log.Println("[warn] JWT_SECRET 未设置，已随机生成（重启后需重新登录）")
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

	srv := &http.Server{
		Addr:              addr,
		Handler:           server.New(st, server.Config{Secret: []byte(secret), AllowRegister: os.Getenv("ALLOW_REGISTER") == "true", Static: static}),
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
