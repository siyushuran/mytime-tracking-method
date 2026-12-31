package store

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"
)

func TestValidRecordData(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		ok   bool
	}{
		{"正常", `{"start":1000,"end":2000}`, true},
		{"结束等于开始", `{"start":1000,"end":1000}`, false},
		{"结束早于开始", `{"start":2000,"end":1000}`, false},
		{"缺结束", `{"start":1000}`, false},
		{"空结束", `{"start":1000,"end":null}`, false},
		{"非法 JSON", `{`, false},
		{"字符串时间", `{"start":"1000","end":"2000"}`, false},
		{"缺开始", `{"end":2000}`, false},
		{"数组载荷", `[1,2]`, false},
		{"null 载荷", `null`, false},
		{"溢出数值", `{"start":1e999,"end":2}`, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ValidRecordData(json.RawMessage(c.raw)); got != c.ok {
				t.Fatalf("ValidRecordData(%s) = %v, want %v", c.raw, got, c.ok)
			}
		})
	}
}

func newStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func mustUser(t *testing.T, s *Store) int64 {
	t.Helper()
	u, err := s.CreateUser("u1", "hash")
	if err != nil {
		t.Fatal(err)
	}
	return u.ID
}

// 非法记录必须回传 id：静默丢弃会让前端清掉 dirty，记录永远只留在本地。
func TestPushReportsInvalidRecords(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	res, err := s.Push(uid, []Change{
		{ID: "good", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
		{ID: "bad-order", Kind: "record", Data: json.RawMessage(`{"start":2,"end":1}`)},
		{ID: "bad-missing", Kind: "record", Data: json.RawMessage(`{"start":1}`)},
		{ID: "bad-kind", Kind: "unknown", Data: json.RawMessage(`{}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Accepted != 1 {
		t.Fatalf("accepted = %d, want 1", res.Accepted)
	}
	want := map[string]bool{"bad-order": true, "bad-missing": true}
	if len(res.Invalid) != len(want) {
		t.Fatalf("invalid = %v, want %v", res.Invalid, want)
	}
	for _, id := range res.Invalid {
		if !want[id] {
			t.Fatalf("unexpected invalid id %q", id)
		}
	}
	// 未知 kind 不该冒充记录 id 回传
	for _, id := range res.Invalid {
		if id == "bad-kind" {
			t.Fatal("unknown kind must not be reported as invalid record")
		}
	}
}

// 软删除墓碑不校验时间：否则删不掉一条已经损坏的记录。
func TestPushAcceptsTombstoneOfInvalidRecord(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	res, err := s.Push(uid, []Change{
		{ID: "bad", Kind: "record", Data: json.RawMessage(`{"start":2,"end":1}`), Deleted: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Accepted != 1 || len(res.Invalid) != 0 {
		t.Fatalf("accepted=%d invalid=%v, want 1 / []", res.Accepted, res.Invalid)
	}
}

// 过滤与计数只在一处，skipped 才不会少报。
func TestForceImportCountsEverySkip(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	oversized := make([]byte, MaxDataBytes+1)
	for i := range oversized {
		oversized[i] = ' '
	}
	oversized[0] = '{'
	oversized[1] = '}'

	n, skipped, err := s.ForceImport(uid, []Change{
		{ID: "good", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
		{ID: "bad-time", Kind: "record", Data: json.RawMessage(`{"start":2,"end":1}`)},
		{ID: "bad-kind", Kind: "unknown", Data: json.RawMessage(`{}`)},
		{ID: "", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
		{ID: "too-big", Kind: "record", Data: json.RawMessage(oversized)},
		{ID: "null-data", Kind: "category", Data: json.RawMessage(`null`)},
		{ID: "array-data", Kind: "category", Data: json.RawMessage(`[1,2]`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("imported = %d, want 1", n)
	}
	if skipped != 6 {
		t.Fatalf("skipped = %d, want 6", skipped)
	}
}

// 非 record 实体被校验丢弃时也必须回执：只回传 record id 会让前端照常清 dirty，
// 分类/标签/快捷项就永远只留在本地，其他设备看不到，且用户毫无察觉。
func TestPushReportsInvalidKeysForEveryKind(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	res, err := s.Push(uid, []Change{
		{ID: "good", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
		{ID: "bad-time", Kind: "record", Data: json.RawMessage(`{"start":2,"end":1}`)},
		{ID: "null-cat", Kind: "category", Data: json.RawMessage(`null`)},
		{ID: "arr-tag", Kind: "tag", Data: json.RawMessage(`[1,2]`)},
		{ID: "unknown-kind", Kind: "unknown", Data: json.RawMessage(`{}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Accepted != 1 {
		t.Fatalf("accepted = %d, want 1", res.Accepted)
	}
	want := map[string]bool{
		"record:bad-time": true,
		"category:null-cat": true,
		"tag:arr-tag":       true,
		"unknown:unknown-kind": true,
	}
	if len(res.InvalidKeys) != len(want) {
		t.Fatalf("invalidKeys = %v, want %v", res.InvalidKeys, want)
	}
	for _, k := range res.InvalidKeys {
		if !want[k] {
			t.Fatalf("unexpected invalid key %q", k)
		}
	}
	// 兼容字段仍然只含记录 id
	if len(res.Invalid) != 1 || res.Invalid[0] != "bad-time" {
		t.Fatalf("invalid = %v, want [bad-time]", res.Invalid)
	}
}

// 合并导入不删除备份外的实体；替换导入必须删除（写成墓碑，其他设备才能同步到）。
func TestReplaceImportRemovesEntitiesMissingFromBackup(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	if _, err := s.Push(uid, []Change{
		{ID: "keep", Kind: "record", Data: json.RawMessage(`{"start":1,"end":2}`)},
		{ID: "extra", Kind: "record", Data: json.RawMessage(`{"start":3,"end":4}`)},
	}); err != nil {
		t.Fatal(err)
	}

	backup := []Change{{ID: "keep", Kind: "record", Data: json.RawMessage(`{"start":10,"end":20}`)}}

	imported, skipped, err := s.ForceImport(uid, backup)
	if err != nil || imported != 1 || skipped != 0 {
		t.Fatalf("merge import = %d/%d/%v", imported, skipped, err)
	}
	all, err := s.All(uid)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 {
		t.Fatalf("合并导入后实体数 = %d, want 2（不应删除备份外实体）", len(all))
	}

	imported, skipped, removed, err := s.ReplaceImport(uid, backup)
	if err != nil || imported != 1 || skipped != 0 || removed != 1 {
		t.Fatalf("replace import = %d/%d/%d/%v", imported, skipped, removed, err)
	}
	all, err = s.All(uid)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].ID != "keep" {
		t.Fatalf("替换导入后应只剩 keep，实际 %+v", all)
	}
	// 多余实体必须以墓碑形式存在（而不是物理删除），否则其他设备拉不到这次删除。
	changes, rev, err := s.Pull(uid, 0)
	if err != nil {
		t.Fatal(err)
	}
	var tombstone bool
	for _, e := range changes {
		if e.ID == "extra" && e.Deleted {
			tombstone = true
		}
	}
	if !tombstone || rev == 0 {
		t.Fatalf("extra 应以墓碑形式可拉取，changes=%+v rev=%d", changes, rev)
	}
}

// 替换导入的白名单只收合法条目：备份里的非法条目既不入库，也不该让服务端已有实体被误删。
func TestReplaceImportIgnoresInvalidBackupEntries(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	if _, err := s.Push(uid, []Change{
		{ID: "server-only", Kind: "category", Data: json.RawMessage(`{"name":"服务端"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	// 备份里同一 id 但 data 非法：它不会入库，也不能算进白名单。
	imported, skipped, removed, err := s.ReplaceImport(uid, []Change{
		{ID: "server-only", Kind: "category", Data: json.RawMessage(`null`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if imported != 0 || skipped != 1 {
		t.Fatalf("imported=%d skipped=%d, want 0/1", imported, skipped)
	}
	_ = removed
	all, err := s.All(uid)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 {
		t.Fatalf("服务端已有实体被误删：%+v", all)
	}
}

// 改密码必须推进令牌版本，否则 90 天有效期内的旧 JWT 依然可用。
func TestUpdatePasswordBumpsTokenVersion(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	before, err := s.UserByID(uid)
	if err != nil {
		t.Fatal(err)
	}
	if before.TokenVer != 0 {
		t.Fatalf("初始 token_ver = %d, want 0", before.TokenVer)
	}
	if err := s.UpdatePassword(uid, "new-hash"); err != nil {
		t.Fatal(err)
	}
	after, err := s.UserByID(uid)
	if err != nil {
		t.Fatal(err)
	}
	if after.TokenVer != before.TokenVer+1 {
		t.Fatalf("token_ver = %d, want %d", after.TokenVer, before.TokenVer+1)
	}
	if after.PwHash != "new-hash" {
		t.Fatalf("pw_hash 未更新")
	}
}

// 增量游标不变式：Pull 返回的 rev 之前不允许存在未返回的实体。
// 实体查询与 `SELECT rev` 分成两条独立语句时，并发写入会让 rev 前进而 changes 落后，
// 客户端把 lastRev 设成 res.rev 后就永久跳过那条增量。
func TestPullNeverSkipsEntitiesUnderConcurrentWrites(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	const writers = 4
	const perWriter = 40
	done := make(chan struct{})
	for w := 0; w < writers; w++ {
		go func(w int) {
			defer func() { done <- struct{}{} }()
			for i := 0; i < perWriter; i++ {
				id := fmt.Sprintf("w%d-%d", w, i)
				_, err := s.Push(uid, []Change{
					{ID: id, Kind: "category", Data: json.RawMessage(`{"name":"x"}`)},
				})
				if err != nil {
					t.Errorf("push: %v", err)
					return
				}
			}
		}(w)
	}

	seen := map[string]int64{}
	for i := 0; i < 60; i++ {
		changes, rev, err := s.Pull(uid, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range changes {
			seen[e.ID] = e.Rev
		}
		// 不变式：所有 rev <= rev 的实体都必须在本次结果里
		rows, err := s.db.Query(`SELECT id, rev FROM entities WHERE user_id=? AND rev<=?`, uid, rev)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var id string
			var r int64
			if err := rows.Scan(&id, &r); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			if _, ok := seen[id]; !ok {
				rows.Close()
				t.Fatalf("实体 %s (rev=%d) 落在本次 rev=%d 之前却没被返回：增量被永久跳过", id, r, rev)
			}
		}
		rows.Close()
	}
	for i := 0; i < writers; i++ {
		<-done
	}
	if len(seen) != writers*perWriter {
		t.Fatalf("累计看到 %d 个实体, want %d", len(seen), writers*perWriter)
	}
}

// data 为 null/数组/标量会让前端在 .data.name 上抛 TypeError，必须在服务端拦掉。
func TestAcceptableRejectsNonObjectData(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)

	for _, raw := range []string{`null`, `[1,2]`, `"x"`, `42`, `true`} {
		n, skipped, err := s.ForceImport(uid, []Change{
			{ID: "c-" + raw, Kind: "category", Data: json.RawMessage(raw)},
		})
		if err != nil {
			t.Fatal(err)
		}
		if n != 0 || skipped != 1 {
			t.Fatalf("data=%s: imported=%d skipped=%d, want 0/1", raw, n, skipped)
		}
	}

	// 空对象是合法的（字段由前端兜底）
	n, _, err := s.ForceImport(uid, []Change{{ID: "ok", Kind: "category", Data: json.RawMessage(`{}`)}})
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("empty object should be accepted, imported=%d", n)
	}
}
