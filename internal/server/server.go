// Package server 提供 HTTP API 与前端静态资源服务。
package server

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"mytime/internal/auth"
	"mytime/internal/store"
)

// Config 服务配置。
type Config struct {
	Secret        []byte
	AllowRegister bool
	Static        fs.FS
	// BackupDir 为替换恢复前自动快照的落盘目录；为空时跳过（测试或旧调用）。
	BackupDir string
}

type ctxKey int

const userKey ctxKey = 1

// Server HTTP 服务。
type Server struct {
	st      *store.Store
	cfg     Config
	mux     *http.ServeMux
	limiter *rateLimiter
}

// New 创建服务并注册路由。
func New(st *store.Store, cfg Config) *Server {
	s := &Server{st: st, cfg: cfg, mux: http.NewServeMux(), limiter: newRateLimiter()}
	s.routes()
	return s
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "time": time.Now().UnixMilli()})
	})
	s.mux.HandleFunc("POST /api/auth/register", s.handleRegister)
	s.mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	s.mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	s.mux.HandleFunc("GET /api/auth/me", s.handleMe)
	s.mux.HandleFunc("POST /api/auth/password", s.requireAuth(s.handlePassword))
	s.mux.HandleFunc("POST /api/sync", s.requireAuth(s.handleSync))
	s.mux.HandleFunc("GET /api/export", s.requireAuth(s.handleExport))
	s.mux.HandleFunc("POST /api/import", s.requireAuth(s.handleImport))
	s.mux.HandleFunc("/", s.handleStatic)
}

// ServeHTTP 入口：统一加安全响应头。
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	w.Header().Set("Referrer-Policy", "same-origin")
	s.mux.ServeHTTP(w, r)
}

// ---------- 通用 ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func readJSON(r *http.Request, v any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 32<<20))
	return dec.Decode(v)
}

func currentUser(r *http.Request) *store.User {
	u, _ := r.Context().Value(userKey).(*store.User)
	return u
}

const cookieName = "mytime_token"

// requireAuth 校验登录态并把用户注入 context。
func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(cookieName)
		if err != nil {
			writeErr(w, http.StatusUnauthorized, "未登录")
			return
		}
		claims, err := auth.Verify(s.cfg.Secret, c.Value)
		if err != nil {
			writeErr(w, http.StatusUnauthorized, "登录已过期，请重新登录")
			return
		}
		u, err := s.st.UserByID(claims.UID)
		if err != nil {
			writeErr(w, http.StatusUnauthorized, "账号不存在")
			return
		}
		// 令牌版本不匹配 = 密码已改过，签发于改密之前的令牌一律作废。
		if claims.Ver != u.TokenVer {
			writeErr(w, http.StatusUnauthorized, "登录已过期，请重新登录")
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), userKey, u)))
	}
}

// guardCSRF 要求写请求必须是 JSON，避免表单跨站提交。
func guardCSRF(w http.ResponseWriter, r *http.Request) bool {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return true
	}
	ct := r.Header.Get("Content-Type")
	if !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "需要 application/json")
		return false
	}
	return true
}

func (s *Server) setCookie(w http.ResponseWriter, r *http.Request, token string) {
	secure := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   60 * 60 * 24 * 90,
	})
}

// ---------- 鉴权 ----------

type creds struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func validCreds(c creds) bool {
	if len([]rune(c.Username)) < 2 || len([]rune(c.Username)) > 32 {
		return false
	}
	return len(c.Password) >= 6 && len(c.Password) <= 128
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !guardCSRF(w, r) {
		return
	}
	s.limiter.prune()
	if !s.limiter.allow("ip:"+clientIP(r), ipLimit, limitWindow) {
		writeErr(w, http.StatusTooManyRequests, "尝试过于频繁，请几分钟后再试")
		return
	}
	var c creds
	if err := readJSON(r, &c); err != nil || !validCreds(c) {
		writeErr(w, http.StatusBadRequest, "用户名 2-32 字符，密码至少 6 位")
		return
	}
	c.Username = strings.TrimSpace(c.Username)
	n, err := s.st.CountUsers()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "服务器错误")
		return
	}
	if n > 0 && !s.cfg.AllowRegister {
		writeErr(w, http.StatusForbidden, "注册已关闭，请联系管理员建号")
		return
	}
	hash, err := auth.HashPassword(c.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "服务器错误")
		return
	}
	u, err := s.st.CreateUser(c.Username, hash)
	if err != nil {
		writeErr(w, http.StatusConflict, "用户名已存在")
		return
	}
	token, _ := auth.Sign(s.cfg.Secret, u.ID, u.Username, u.TokenVer, 90*24*time.Hour)
	s.setCookie(w, r, token)
	writeJSON(w, http.StatusOK, map[string]any{"id": u.ID, "username": u.Username, "rev": int64(0)})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !guardCSRF(w, r) {
		return
	}
	s.limiter.prune()
	ip := clientIP(r)
	if !s.limiter.allow("ip:"+ip, ipLimit, limitWindow) {
		writeErr(w, http.StatusTooManyRequests, "尝试过于频繁，请几分钟后再试")
		return
	}
	var c creds
	if err := readJSON(r, &c); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	name := strings.TrimSpace(c.Username)
	acctKey := "acct:" + name
	// 账号配额在密码校验之前扣：否则攻击者可以用错误密码无限试探而不消耗配额。
	// 不存在的账号同样占配额 —— 否则「哪些用户名存在」可以被无成本枚举。
	if !s.limiter.allow(acctKey, accountLimit, limitWindow) {
		writeErr(w, http.StatusTooManyRequests, "尝试过于频繁，请几分钟后再试")
		return
	}
	u, err := s.st.UserByName(name)
	if err != nil || !auth.CheckPassword(u.PwHash, c.Password) {
		writeErr(w, http.StatusUnauthorized, "用户名或密码错误")
		return
	}
	// 登录成功清空账号失败计数，避免用户被自己的历史手误锁住。
	s.limiter.reset(acctKey)
	token, _ := auth.Sign(s.cfg.Secret, u.ID, u.Username, u.TokenVer, 90*24*time.Hour)
	s.setCookie(w, r, token)
	writeJSON(w, http.StatusOK, map[string]any{"id": u.ID, "username": u.Username, "rev": u.Rev})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if !guardCSRF(w, r) {
		return
	}
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/", MaxAge: -1, HttpOnly: true})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleMe 返回登录态。未登录时也返回 200（authenticated=false），避免前端冷启动刷 401 报错。
func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie(cookieName)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	claims, err := auth.Verify(s.cfg.Secret, c.Value)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	u, err := s.st.UserByID(claims.UID)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	// 改过密码后旧令牌失效：前端据此回登录页，而不是带着废令牌继续同步。
	if claims.Ver != u.TokenVer {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true, "id": u.ID, "username": u.Username, "rev": u.Rev,
	})
}

func (s *Server) handlePassword(w http.ResponseWriter, r *http.Request) {
	if !guardCSRF(w, r) {
		return
	}
	var body struct {
		Old string `json:"old"`
		New string `json:"new"`
	}
	if err := readJSON(r, &body); err != nil || len(body.New) < 6 {
		writeErr(w, http.StatusBadRequest, "新密码至少 6 位")
		return
	}
	u := currentUser(r)
	if !auth.CheckPassword(u.PwHash, body.Old) {
		writeErr(w, http.StatusForbidden, "原密码错误")
		return
	}
	hash, err := auth.HashPassword(body.New)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "服务器错误")
		return
	}
	if err := s.st.UpdatePassword(u.ID, hash); err != nil {
		writeErr(w, http.StatusInternalServerError, "服务器错误")
		return
	}
	// UpdatePassword 已推进 token_ver：其他设备上的旧令牌立即失效。
	// 当前会话换发新令牌，否则改完密码自己就被踢下线。
	fresh, err := s.st.UserByID(u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "服务器错误")
		return
	}
	if token, err := auth.Sign(s.cfg.Secret, fresh.ID, fresh.Username, fresh.TokenVer, 90*24*time.Hour); err == nil {
		s.setCookie(w, r, token)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---------- 同步 ----------

type syncReq struct {
	Since   int64          `json:"since"`
	Changes []store.Change `json:"changes"`
}

func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) {
	if !guardCSRF(w, r) {
		return
	}
	u := currentUser(r)
	var req syncReq
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	res, err := s.st.Push(u.ID, req.Changes)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "写入失败: "+err.Error())
		return
	}
	changes, rev, err := s.st.Pull(u.ID, req.Since)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取失败: "+err.Error())
		return
	}
	// 被拒绝的条目若不在本次拉取窗口内，也要回传给前端覆盖本地。
	seen := make(map[string]bool, len(changes))
	for _, c := range changes {
		seen[c.Kind+"/"+c.ID] = true
	}
	for _, e := range res.Rejected {
		if !seen[e.Kind+"/"+e.ID] {
			changes = append(changes, e)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"rev":         rev,
		"accepted":    res.Accepted,
		"rejected":    len(res.Rejected),
		"invalid":     res.Invalid,
		"invalidKeys": res.InvalidKeys,
		"changes":     changes,
		"serverAt":    time.Now().UnixMilli(),
	})
}

// ---------- 导出 / 导入 ----------

type backup struct {
	Version    int            `json:"version"`
	ExportedAt int64          `json:"exportedAt"`
	Username   string         `json:"username"`
	Entities   []store.Entity `json:"entities"`
	// Mode 导入语义："merge"（默认，只覆盖备份中存在的实体）或
	// "replace"（把备份中不存在的实体一并删除，回到备份时点）。
	// 缺省按 merge 处理，兼容本版本之前导出的备份文件。
	Mode string `json:"mode,omitempty"`
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	all, err := s.st.All(u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "导出失败")
		return
	}
	format := r.URL.Query().Get("format")
	stamp := time.Now().Format("20060102-150405")
	if format == "csv" {
		s.exportCSV(w, all, stamp)
		return
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="mytime-backup-%s.json"`, stamp))
	writeJSON(w, http.StatusOK, backup{
		Version: 1, ExportedAt: time.Now().UnixMilli(), Username: u.Username, Entities: all,
	})
}

type recData struct {
	Activity   string   `json:"activity"`
	CategoryID string   `json:"categoryId"`
	TagIDs     []string `json:"tagIds"`
	Start      int64    `json:"start"`
	End        int64    `json:"end"`
	Note       string   `json:"note"`
}

type nameData struct {
	Name  string `json:"name"`
	Label string `json:"label"`
	Color string `json:"color"`
}

// csvCell 转义 CSV 公式注入。
//
// Excel / LibreOffice 会把 `=`、`+`、`-`、`@` 开头的单元格当公式执行，
// 活动名、分类名、备注都是用户可控文本，`=cmd|'/c ...'!A0` 这类载荷可以直接落地。
// 前置单引号是通用的中和方式：Excel 显示时去掉引号，公式不再求值。
// CSV 只用于二次分析，不是恢复格式（恢复走 JSON），因此转义不会影响回灌。
func csvCell(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r', '\n':
		return "'" + s
	}
	return s
}

func (s *Server) exportCSV(w http.ResponseWriter, all []store.Entity, stamp string) {
	cats := map[string]string{}
	tags := map[string]string{}
	for _, e := range all {
		var nd nameData
		if json.Unmarshal(e.Data, &nd) != nil {
			continue
		}
		switch e.Kind {
		case "category":
			cats[e.ID] = nd.Name
		case "tag":
			tags[e.ID] = nd.Name
		}
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="mytime-records-%s.csv"`, stamp))
	_, _ = w.Write([]byte("\xEF\xBB\xBF")) // BOM，Excel 直接打开不乱码
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"id", "活动", "分类", "标签", "开始时间", "结束时间", "时长(分钟)", "备注"})
	for _, e := range all {
		if e.Kind != "record" {
			continue
		}
		// 时间异常的记录不进 CSV，否则会导出负时长
		if !store.ValidRecordData(e.Data) {
			continue
		}
		var rd recData
		if json.Unmarshal(e.Data, &rd) != nil {
			continue
		}
		tagNames := make([]string, 0, len(rd.TagIDs))
		for _, id := range rd.TagIDs {
			if n := tags[id]; n != "" {
				tagNames = append(tagNames, n)
			}
		}
		mins := float64(rd.End-rd.Start) / 60000.0
		_ = cw.Write([]string{
			csvCell(e.ID),
			csvCell(rd.Activity),
			csvCell(cats[rd.CategoryID]),
			csvCell(strings.Join(tagNames, ";")),
			time.UnixMilli(rd.Start).In(time.Local).Format("2006-01-02 15:04"),
			time.UnixMilli(rd.End).In(time.Local).Format("2006-01-02 15:04"),
			strconv.FormatFloat(mins, 'f', -1, 64),
			csvCell(rd.Note),
		})
	}
	cw.Flush()
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	if !guardCSRF(w, r) {
		return
	}
	u := currentUser(r)
	raw, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "读取失败")
		return
	}
	var b backup
	if err := json.Unmarshal(raw, &b); err != nil || len(b.Entities) == 0 {
		writeErr(w, http.StatusBadRequest, "不是有效的备份文件（需要 mytime 导出的 JSON）")
		return
	}
	changes := make([]store.Change, 0, len(b.Entities))
	for _, e := range b.Entities {
		changes = append(changes, store.Change{
			ID: e.ID, Kind: e.Kind, Data: e.Data, UpdatedAt: e.UpdatedAt, Deleted: e.Deleted,
		})
	}
	// 过滤与计数都在 importChanges 内部（acceptable 一处），这里不再预筛，
	// 否则超长载荷会在第二处被静默丢弃，skipped 少报。
	if b.Mode == "replace" {
		// 替换恢复不可撤销：先留一份恢复前快照。快照失败就不做恢复 ——
		// 没有安全网的破坏性操作宁可不执行，也不要把用户推到「已经删了但没处找」。
		backupName := ""
		if s.cfg.BackupDir != "" {
			dst, berr := s.st.PreRestoreSnapshot(s.cfg.BackupDir, time.Now())
			if berr != nil {
				writeErr(w, http.StatusInternalServerError, "恢复前快照失败，已取消恢复: "+berr.Error())
				return
			}
			backupName = filepath.Base(dst)
		}
		n, skipped, removed, err := s.st.ReplaceImport(u.ID, changes)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "导入失败: "+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"imported": n, "skipped": skipped, "removed": removed, "backup": backupName,
		})
		return
	}
	n, skipped, err := s.st.ForceImport(u.ID, changes)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "导入失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"imported": n, "skipped": skipped, "removed": 0})
}

// ---------- 静态资源 ----------

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	if s.cfg.Static == nil {
		http.Error(w, "frontend not built", http.StatusNotFound)
		return
	}
	p := strings.TrimPrefix(r.URL.Path, "/")
	if p == "" {
		p = "index.html"
	}
	f, err := s.cfg.Static.Open(p)
	if err != nil {
		// SPA 路由兜底只对「无扩展名的路径」生效。
		// 对 /assets/*.js 之类返回 index.html 会让浏览器按 text/html 拒绝执行模块，
		// 部署新版本后旧页面懒加载已删除的 chunk 直接白屏，且错误信息指向 MIME 而非 404。
		if looksLikeAsset(p) {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		data, err2 := fs.ReadFile(s.cfg.Static, "index.html")
		if err2 != nil {
			http.Error(w, "frontend not built", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(data)
		return
	}
	defer f.Close()
	if st, err := f.Stat(); err == nil && st.IsDir() {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	if strings.HasPrefix(p, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.FileServer(http.FS(s.cfg.Static)).ServeHTTP(w, r)
}

// looksLikeAsset 判断路径是否是静态资源请求（而不是 SPA 客户端路由）。
// 判据是最后一段带扩展名：路由路径（/settings、/calendar）不带扩展名，
// 资源路径（assets/index-abc.js、favicon.ico）一定带。
func looksLikeAsset(p string) bool {
	return path.Ext(path.Base(p)) != ""
}
