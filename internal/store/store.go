// Package store 负责 SQLite 持久化。
// 设计取舍：所有可同步对象（分类/标签/记录/快捷项/目标/每日一句）统一存进 entities 表，
// data 为 JSON。服务端只做「存 + 同步 + 导出」，统计聚合全部由前端本地计算，
// 这样同步只有一条代码路径，新增实体类型不需要改表结构。
package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// Kind 允许同步的实体类型。
var Kinds = map[string]bool{
	"category": true,
	"tag":      true,
	"record":   true,
	"shortcut": true,
	"goal":     true,
	"note":     true,
}

// MaxDataBytes 单个实体 JSON 上限，防止异常载荷。
const MaxDataBytes = 64 * 1024

// Entity 对外暴露的实体结构。
type Entity struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	Data      json.RawMessage `json:"data"`
	UpdatedAt int64           `json:"updatedAt"`
	Deleted   bool            `json:"deleted"`
	Rev       int64           `json:"rev"`
}

// Change 客户端推送的变更（不含 rev）。
type Change struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	Data      json.RawMessage `json:"data"`
	UpdatedAt int64           `json:"updatedAt"`
	Deleted   bool            `json:"deleted"`
}

// User 用户。
type User struct {
	ID        int64  `json:"id"`
	Username  string `json:"username"`
	PwHash    string `json:"-"`
	CreatedAt int64  `json:"createdAt"`
	Rev       int64  `json:"-"`
}

// ErrNotFound 未找到。
var ErrNotFound = errors.New("not found")

// ErrConflict 用户名已存在。
var ErrConflict = errors.New("conflict")

// Store 数据库封装。
type Store struct{ db *sql.DB }

// Open 打开（或创建）数据库并执行建表。
func Open(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("mkdir data dir: %w", err)
	}
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	// 单进程串行写，避免多端同时写入时 SQLITE_BUSY。
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) migrate() error {
	schema := `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS entities(
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL,
  PRIMARY KEY(user_id, kind, id)
);
CREATE INDEX IF NOT EXISTS idx_entities_rev ON entities(user_id, rev);
`
	_, err := s.db.Exec(schema)
	return err
}

// Close 关闭数据库。
func (s *Store) Close() error { return s.db.Close() }

// CountUsers 用户总数，用于判断是否允许首个账号自助注册。
func (s *Store) CountUsers() (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n)
	return n, err
}

// CreateUser 新建用户。
func (s *Store) CreateUser(username, pwHash string) (*User, error) {
	now := time.Now().UnixMilli()
	res, err := s.db.Exec(`INSERT INTO users(username, pw_hash, created_at, rev) VALUES(?,?,?,0)`, username, pwHash, now)
	if err != nil {
		return nil, ErrConflict
	}
	id, _ := res.LastInsertId()
	return &User{ID: id, Username: username, PwHash: pwHash, CreatedAt: now}, nil
}

// UserByName 按用户名查询。
func (s *Store) UserByName(name string) (*User, error) {
	u := &User{}
	err := s.db.QueryRow(`SELECT id, username, pw_hash, created_at, rev FROM users WHERE username=?`, name).
		Scan(&u.ID, &u.Username, &u.PwHash, &u.CreatedAt, &u.Rev)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return u, err
}

// UserByID 按 ID 查询。
func (s *Store) UserByID(id int64) (*User, error) {
	u := &User{}
	err := s.db.QueryRow(`SELECT id, username, pw_hash, created_at, rev FROM users WHERE id=?`, id).
		Scan(&u.ID, &u.Username, &u.PwHash, &u.CreatedAt, &u.Rev)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return u, err
}

// UpdatePassword 修改密码。
func (s *Store) UpdatePassword(userID int64, pwHash string) error {
	_, err := s.db.Exec(`UPDATE users SET pw_hash=? WHERE id=?`, pwHash, userID)
	return err
}

// nextRev 取用户级单调递增版本号。
func nextRev(tx *sql.Tx, userID int64) (int64, error) {
	if _, err := tx.Exec(`UPDATE users SET rev = rev + 1 WHERE id=?`, userID); err != nil {
		return 0, err
	}
	var rev int64
	err := tx.QueryRow(`SELECT rev FROM users WHERE id=?`, userID).Scan(&rev)
	return rev, err
}

// PushResult 推送结果。
type PushResult struct {
	Accepted int      `json:"accepted"`
	Rejected []Entity `json:"rejected"` // 被服务端较新版本拒绝的条目，返回服务端版本供前端覆盖本地
	Invalid  []string `json:"invalid"`  // 业务校验失败而丢弃的记录 id，必须回传，否则前端会当成已同步
}

// ValidRecordData 校验记录起止时间为有限数且结束晚于开始。
func ValidRecordData(raw json.RawMessage) bool {
	var rd struct {
		Start *float64 `json:"start"`
		End   *float64 `json:"end"`
	}
	if json.Unmarshal(raw, &rd) != nil || rd.Start == nil || rd.End == nil {
		return false
	}
	finite := func(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }
	return finite(*rd.Start) && finite(*rd.End) && *rd.End > *rd.Start
}

// isJSONObject 载荷必须是 JSON 对象。
// `null` / 数组 / 标量都会让前端在 data.name、data.color、data.activity 上抛 TypeError，
// 而崩溃点是导入备份或同步别人的数据 —— 属于结构性不变量，与业务语义无关。
func isJSONObject(raw json.RawMessage) bool {
	var v map[string]json.RawMessage
	return json.Unmarshal(raw, &v) == nil && v != nil
}

// acceptable 判定一条变更能否入库。kind/id/大小/结构是通用约束，
// record 额外要求时间合法。过滤规则只此一处，导入与同步共用。
func acceptable(c Change) bool {
	if !Kinds[c.Kind] || c.ID == "" || len(c.Data) > MaxDataBytes {
		return false
	}
	if !isJSONObject(c.Data) {
		return false
	}
	if c.Kind == "record" && !c.Deleted && !ValidRecordData(c.Data) {
		return false
	}
	return true
}

// Push 应用客户端变更。冲突规则：updatedAt 较大者胜（记录级最后写入胜出）。
func (s *Store) Push(userID int64, changes []Change) (*PushResult, error) {
	res := &PushResult{Rejected: []Entity{}, Invalid: []string{}}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	for _, c := range changes {
		if !acceptable(c) {
			// 静默 continue 会让前端清掉 dirty 标记，记录永远只留在本地。
			// 非法记录单独回传 id，前端据此保留数据并标为「时间异常」。
			if c.Kind == "record" && c.ID != "" {
				res.Invalid = append(res.Invalid, c.ID)
			}
			continue
		}
		var cur struct {
			Data      string
			UpdatedAt int64
			Deleted   int
			Rev       int64
		}
		err := tx.QueryRow(`SELECT data, updated_at, deleted, rev FROM entities WHERE user_id=? AND kind=? AND id=?`,
			userID, c.Kind, c.ID).Scan(&cur.Data, &cur.UpdatedAt, &cur.Deleted, &cur.Rev)
		exists := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if exists && cur.UpdatedAt > c.UpdatedAt {
			res.Rejected = append(res.Rejected, Entity{
				ID: c.ID, Kind: c.Kind, Data: json.RawMessage(cur.Data),
				UpdatedAt: cur.UpdatedAt, Deleted: cur.Deleted == 1, Rev: cur.Rev,
			})
			continue
		}
		rev, err := nextRev(tx, userID)
		if err != nil {
			return nil, err
		}
		del := 0
		if c.Deleted {
			del = 1
		}
		_, err = tx.Exec(`INSERT INTO entities(user_id, kind, id, data, updated_at, deleted, rev)
			VALUES(?,?,?,?,?,?,?)
			ON CONFLICT(user_id, kind, id) DO UPDATE SET
			  data=excluded.data, updated_at=excluded.updated_at, deleted=excluded.deleted, rev=excluded.rev`,
			userID, c.Kind, c.ID, string(c.Data), c.UpdatedAt, del, rev)
		if err != nil {
			return nil, err
		}
		res.Accepted++
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return res, nil
}

// Pull 拉取 rev > since 的全部实体。
func (s *Store) Pull(userID, since int64) ([]Entity, int64, error) {
	rows, err := s.db.Query(`SELECT kind, id, data, updated_at, deleted, rev FROM entities
		WHERE user_id=? AND rev>? ORDER BY rev ASC`, userID, since)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []Entity{}
	for rows.Next() {
		var e Entity
		var data string
		var del int
		if err := rows.Scan(&e.Kind, &e.ID, &data, &e.UpdatedAt, &del, &e.Rev); err != nil {
			return nil, 0, err
		}
		e.Data = json.RawMessage(data)
		e.Deleted = del == 1
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	var rev int64
	if err := s.db.QueryRow(`SELECT rev FROM users WHERE id=?`, userID).Scan(&rev); err != nil {
		return nil, 0, err
	}
	return out, rev, nil
}

// All 拉取用户全部实体（导出用）。
func (s *Store) All(userID int64) ([]Entity, error) {
	rows, err := s.db.Query(`SELECT kind, id, data, updated_at, deleted, rev FROM entities
		WHERE user_id=? AND deleted=0 ORDER BY kind, updated_at`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Entity{}
	for rows.Next() {
		var e Entity
		var data string
		var del int
		if err := rows.Scan(&e.Kind, &e.ID, &data, &e.UpdatedAt, &del, &e.Rev); err != nil {
			return nil, err
		}
		e.Data = json.RawMessage(data)
		e.Deleted = del == 1
		out = append(out, e)
	}
	return out, rows.Err()
}

// ForceImport 导入备份：忽略时间戳，一律以导入时刻覆盖（恢复语义）。
// 返回入库条数与被过滤掉的条数 —— 过滤只走 acceptable 一处，计数才不会漏报。
func (s *Store) ForceImport(userID int64, changes []Change) (imported, skipped int, err error) {
	now := time.Now().UnixMilli()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback()
	for _, c := range changes {
		if !acceptable(c) {
			skipped++
			continue
		}
		rev, err := nextRev(tx, userID)
		if err != nil {
			return 0, 0, err
		}
		del := 0
		if c.Deleted {
			del = 1
		}
		if _, err := tx.Exec(`INSERT INTO entities(user_id, kind, id, data, updated_at, deleted, rev)
			VALUES(?,?,?,?,?,?,?)
			ON CONFLICT(user_id, kind, id) DO UPDATE SET
			  data=excluded.data, updated_at=excluded.updated_at, deleted=excluded.deleted, rev=excluded.rev`,
			userID, c.Kind, c.ID, string(c.Data), now, del, rev); err != nil {
			return 0, 0, err
		}
		imported++
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, err
	}
	return imported, skipped, nil
}
