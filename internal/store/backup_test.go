package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBackupToCreatesUsableSnapshot(t *testing.T) {
	s := newStore(t)
	uid := mustUser(t, s)
	if _, err := s.Push(uid, []Change{
		{ID: "r1", Kind: "record", Data: json.RawMessage(`{"start":1000,"end":2000}`), UpdatedAt: 1},
	}); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	dst, err := s.Snapshot(dir, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dst); err != nil {
		t.Fatalf("snapshot missing: %v", err)
	}
	// 快照本身必须是可打开的完整数据库，且数据完整。
	restored, err := Open(dst)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer restored.Close()
	all, err := restored.All(uid)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].ID != "r1" {
		t.Fatalf("snapshot data = %+v", all)
	}
	// 目标已存在时拒绝覆盖，避免误删已有快照。
	if err := s.BackupTo(dst); err == nil {
		t.Fatal("BackupTo 应拒绝覆盖已存在的目标")
	}
}

func TestPruneBackupsOnlyTouchesOwnSnapshots(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	var own []string
	for i, name := range []string{
		SnapshotPrefix + "20260101-000000.000.db",
		PreRestorePrefix + "20260102-000000.000.db",
		SnapshotPrefix + "20260103-000000.000.db",
	} {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		mod := now.Add(time.Duration(i) * time.Hour)
		if err := os.Chtimes(p, mod, mod); err != nil {
			t.Fatal(err)
		}
		own = append(own, p)
	}
	other := filepath.Join(dir, "keep-me.db")
	if err := os.WriteFile(other, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	removed, err := PruneBackups(dir, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 2 {
		t.Fatalf("removed = %v, want 2", removed)
	}
	// 最新的第 3 个 + 非本程序文件都必须留下。
	for _, p := range []string{own[2], other} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("%s 不应被删除: %v", p, err)
		}
	}
	for _, p := range own[:2] {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("%s 应被删除", p)
		}
	}
}
