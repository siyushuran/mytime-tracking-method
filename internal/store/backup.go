package store

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	// 自动快照文件名前缀。
	SnapshotPrefix = "mytime-"
	// 替换恢复前自动留下的快照前缀。
	PreRestorePrefix = "pre-restore-"
)

// BackupTo 用 VACUUM INTO 生成一致性快照。
//
// WAL 模式下直接拷贝 .db 文件可能拿到与 -wal 不匹配的旧快照；VACUUM INTO 由
// SQLite 在同一读快照上导出完整数据库文件，不阻塞在线读写。
// 先写临时文件再改名：中途失败或磁盘满不会留下一个看起来可用、实际损坏的备份。
func (s *Store) BackupTo(dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("mkdir backup dir: %w", err)
	}
	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf("backup target exists: %s", dst)
	} else if !os.IsNotExist(err) {
		return err
	}
	tmp := dst + ".tmp"
	_ = os.Remove(tmp)
	quoted := "'" + strings.ReplaceAll(tmp, "'", "''") + "'"
	if _, err := s.db.Exec("VACUUM INTO " + quoted); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("vacuum into: %w", err)
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("rename backup: %w", err)
	}
	return nil
}

// Snapshot 生成一份时间戳命名的自动快照，返回完整路径。
func (s *Store) Snapshot(dir string, now time.Time) (string, error) {
	name := SnapshotPrefix + now.Format("20060102-150405.000") + ".db"
	dst := filepath.Join(dir, name)
	if err := s.BackupTo(dst); err != nil {
		return "", err
	}
	return dst, nil
}

// PreRestoreSnapshot 在替换恢复之前生成一份安全网快照，返回完整路径。
func (s *Store) PreRestoreSnapshot(dir string, now time.Time) (string, error) {
	name := PreRestorePrefix + now.Format("20060102-150405.000") + ".db"
	dst := filepath.Join(dir, name)
	if err := s.BackupTo(dst); err != nil {
		return "", err
	}
	return dst, nil
}

// PruneBackups 只清理本程序生成的两类快照（mytime-*.db / pre-restore-*.db），
// 按修改时间保留最新的 keep 份，其余删除。用户放进该目录的其他文件不会被碰。
func PruneBackups(dir string, keep int) ([]string, error) {
	if keep < 0 {
		return nil, nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	type item struct {
		name string
		mod  time.Time
	}
	var list []item
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		n := e.Name()
		if !strings.HasSuffix(n, ".db") {
			continue
		}
		if !strings.HasPrefix(n, SnapshotPrefix) && !strings.HasPrefix(n, PreRestorePrefix) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		list = append(list, item{name: n, mod: info.ModTime()})
	}
	sort.Slice(list, func(i, j int) bool {
		if !list[i].mod.Equal(list[j].mod) {
			return list[i].mod.After(list[j].mod)
		}
		return list[i].name > list[j].name
	})
	if len(list) <= keep {
		return nil, nil
	}
	var removed []string
	for _, it := range list[keep:] {
		if err := os.Remove(filepath.Join(dir, it.name)); err != nil {
			return removed, err
		}
		removed = append(removed, it.name)
	}
	return removed, nil
}

// BackupLoop 启动时立即做一次快照，之后每 every 一次，每次清理到 keep 份。
// 返回的 stop 用于测试或优雅退出；重复调用 stop 安全。
func (s *Store) BackupLoop(dir string, every time.Duration, keep int) (stop func()) {
	done := make(chan struct{})
	var stopped bool
	run := func() {
		if _, err := s.Snapshot(dir, time.Now()); err != nil {
			log.Printf("[backup] snapshot failed: %v", err)
			return
		}
		if removed, err := PruneBackups(dir, keep); err != nil {
			log.Printf("[backup] prune failed: %v", err)
		} else if len(removed) > 0 {
			log.Printf("[backup] pruned %d old snapshot(s)", len(removed))
		}
	}
	go func() {
		run()
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				run()
			}
		}
	}()
	return func() {
		if stopped {
			return
		}
		stopped = true
		close(done)
	}
}
