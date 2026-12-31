package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"mytime/internal/auth"
	"mytime/internal/store"
)

func newServer(t *testing.T) (*Server, *store.Store) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	s := New(st, Config{Secret: []byte("test-secret"), Static: fstest.MapFS{
		"index.html":      {Data: []byte("<html>spa</html>")},
		"assets/index.js": {Data: []byte("console.log(1)")},
		"favicon.ico":     {Data: []byte("ico")},
	}})
	return s, st
}

func do(t *testing.T, s *Server, r *http.Request) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

// CSV 公式注入：活动名/分类名/备注都是用户可控文本，原样写入会让 Excel 执行公式。
func TestExportCSVEscapesFormulaPrefixes(t *testing.T) {
	s, st := newServer(t)
	u, err := st.CreateUser("u1", "hash")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Push(u.ID, []store.Change{
		{ID: "c1", Kind: "category", Data: json.RawMessage(`{"name":"=SUM(A1)"}`)},
		{ID: "r1", Kind: "record", Data: json.RawMessage(
			`{"activity":"=cmd|'/c calc'!A0","categoryId":"c1","tagIds":[],"start":1000,"end":2000,"note":"+1+1"}`)},
	}); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/export?format=csv", nil)
	req.AddCookie(loginCookie(t, s, u))
	w := do(t, s, req)
	body := w.Body.String()

	for _, raw := range []string{"=cmd|", "=SUM(A1)", "\n+1+1"} {
		if strings.Contains(body, "\n"+raw) || strings.Contains(body, ","+raw) {
			t.Fatalf("CSV 出现未转义的公式前缀 %q:\n%s", raw, body)
		}
	}
	for _, escaped := range []string{"'=cmd|", "'=SUM(A1)", "'+1+1"} {
		if !strings.Contains(body, escaped) {
			t.Fatalf("CSV 缺少转义后的 %q:\n%s", escaped, body)
		}
	}
}

// SPA 兜底不能污染资源路径：部署新版本后旧页面懒加载已删除的 chunk，
// 返回 index.html 会让浏览器按 text/html 拒绝执行模块，表现为白屏。
func TestStaticAssetMissReturns404(t *testing.T) {
	s, _ := newServer(t)

	for _, p := range []string{"/assets/index-oldhash.js", "/assets/chunk.css", "/favicon-abc.ico"} {
		w := do(t, s, httptest.NewRequest(http.MethodGet, p, nil))
		if w.Code != http.StatusNotFound {
			t.Fatalf("%s = %d, want 404", p, w.Code)
		}
		if strings.Contains(w.Body.String(), "spa") {
			t.Fatalf("%s 返回了 index.html 而不是 404", p)
		}
	}
	// 客户端路由仍然兜底到 index.html
	for _, p := range []string{"/", "/settings", "/calendar"} {
		w := do(t, s, httptest.NewRequest(http.MethodGet, p, nil))
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "spa") {
			t.Fatalf("%s = %d, want 200 + index.html", p, w.Code)
		}
	}
}

func loginCookie(t *testing.T, s *Server, u *store.User) *http.Cookie {
	t.Helper()
	tok, err := auth.Sign(s.cfg.Secret, u.ID, u.Username, u.TokenVer, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Cookie{Name: cookieName, Value: tok}
}

// 改密码后旧令牌必须失效（否则 90 天有效期内的旧 JWT 一直可用）。
func TestOldTokenRejectedAfterPasswordChange(t *testing.T) {
	s, st := newServer(t)
	u, err := st.CreateUser("u1", "hash")
	if err != nil {
		t.Fatal(err)
	}
	old := loginCookie(t, s, u)

	if w := do(t, s, authed(http.MethodGet, "/api/auth/me", old)); w.Code != http.StatusOK {
		t.Fatalf("改密前 /api/auth/me = %d", w.Code)
	}
	if err := st.UpdatePassword(u.ID, "new-hash"); err != nil {
		t.Fatal(err)
	}
	if w := do(t, s, authed(http.MethodGet, "/api/auth/me", old)); !strings.Contains(w.Body.String(), "false") {
		t.Fatalf("改密后旧令牌仍被认作已登录: %s", w.Body.String())
	}
	if w := do(t, s, authed(http.MethodGet, "/api/export", old)); w.Code != http.StatusUnauthorized {
		t.Fatalf("改密后旧令牌访问受保护接口 = %d, want 401", w.Code)
	}
}

func authed(method, path string, c *http.Cookie) *http.Request {
	r := httptest.NewRequest(method, path, nil)
	r.AddCookie(c)
	return r
}

// 登录必须限流：per-IP 与 per-account 两条独立配额。
func TestLoginRateLimited(t *testing.T) {
	s, st := newServer(t)
	if _, err := st.CreateUser("u1", "hash"); err != nil {
		t.Fatal(err)
	}
	body := strings.NewReader(`{"username":"u1","password":"wrong"}`)
	var last int
	for i := 0; i < accountLimit+2; i++ {
		r := httptest.NewRequest(http.MethodPost, "/api/auth/login", body)
		r.Header.Set("Content-Type", "application/json")
		last = do(t, s, r).Code
		body = strings.NewReader(`{"username":"u1","password":"wrong"}`)
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("连续失败后状态码 = %d, want 429", last)
	}
}

// 替换恢复与合并导入走不同语义。
func TestImportModeReplace(t *testing.T) {
	s, st := newServer(t)
	u, err := st.CreateUser("u1", "hash")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Push(u.ID, []store.Change{
		{ID: "keep", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
		{ID: "extra", Kind: "record", Data: json.RawMessage(`{"start":3,"end":4}`)},
	}); err != nil {
		t.Fatal(err)
	}

	backup := `{"version":1,"entities":[{"id":"keep","kind":"record","data":{"start":10,"end":20},"updatedAt":0,"deleted":false}],"mode":"replace"}`
	r := httptest.NewRequest(http.MethodPost, "/api/import", strings.NewReader(backup))
	r.Header.Set("Content-Type", "application/json")
	r.AddCookie(loginCookie(t, s, u))
	w := do(t, s, r)
	if w.Code != http.StatusOK {
		t.Fatalf("import = %d: %s", w.Code, w.Body.String())
	}
	var res struct {
		Imported int `json:"imported"`
		Removed  int `json:"removed"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Imported != 1 || res.Removed != 1 {
		t.Fatalf("imported=%d removed=%d, want 1/1", res.Imported, res.Removed)
	}
	all, err := st.All(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].ID != "keep" {
		t.Fatalf("替换恢复后应只剩 keep: %+v", all)
	}
}

// 替换恢复不可撤销：必须先自动留快照，快照里保存的是恢复前的数据。
func TestReplaceImportLeavesPreRestoreSnapshot(t *testing.T) {
	s, st := newServer(t)
	backupDir := t.TempDir()
	s.cfg.BackupDir = backupDir
	u, err := st.CreateUser("u1", "hash")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Push(u.ID, []store.Change{
		{ID: "before", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
	}); err != nil {
		t.Fatal(err)
	}
	backup := `{"version":1,"entities":[{"id":"after","kind":"record","data":{"start":10,"end":20},"updatedAt":0,"deleted":false}],"mode":"replace"}`
	r := httptest.NewRequest(http.MethodPost, "/api/import", strings.NewReader(backup))
	r.Header.Set("Content-Type", "application/json")
	r.AddCookie(loginCookie(t, s, u))
	w := do(t, s, r)
	if w.Code != http.StatusOK {
		t.Fatalf("import = %d: %s", w.Code, w.Body.String())
	}
	var res struct {
		Backup string `json:"backup"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Backup == "" {
		t.Fatal("响应应包含恢复前快照文件名")
	}
	snap, err := store.Open(filepath.Join(backupDir, res.Backup))
	if err != nil {
		t.Fatalf("open pre-restore snapshot: %v", err)
	}
	defer snap.Close()
	old, err := snap.All(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(old) != 1 || old[0].ID != "before" {
		t.Fatalf("快照应保留恢复前的 before 记录，实际 %+v", old)
	}
}

var _ fs.FS = fstest.MapFS{}
