package store

import (
	"encoding/json"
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
