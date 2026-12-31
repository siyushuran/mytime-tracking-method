package main

import (
	"path/filepath"
	"testing"

	"mytime/internal/auth"
	"mytime/internal/store"
)

func TestResetPasswordByUsername(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "mytime.db"))
	if err != nil {
		t.Fatal(err)
	}
	hash, _ := auth.HashPassword("oldpass")
	if _, err := st.CreateUser("alice", hash); err != nil {
		t.Fatal(err)
	}
	st.Close()

	if err := resetPassword(dir, "alice", "brand-new-pass"); err != nil {
		t.Fatalf("resetPassword: %v", err)
	}
	st, err = store.Open(filepath.Join(dir, "mytime.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	u, err := st.UserByName("alice")
	if err != nil {
		t.Fatal(err)
	}
	if !auth.CheckPassword(u.PwHash, "brand-new-pass") {
		t.Fatal("新密码未生效")
	}
	if u.TokenVer != 1 {
		t.Fatalf("token_ver = %d, want 1（旧会话应失效）", u.TokenVer)
	}
	if err := resetPassword(dir, "nobody", "whatever"); err == nil {
		t.Fatal("不存在的用户应报错")
	}
	// 生成的随机密码也要真的能用。
	if pw, err := randomPassword(14); err != nil || len(pw) != 14 {
		t.Fatalf("randomPassword = %q, %v", pw, err)
	}
}
