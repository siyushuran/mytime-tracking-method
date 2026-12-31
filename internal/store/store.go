// Package store 负责 SQLite 持久化。
// 设计取舍：所有可同步对象（分类/标签/记录/快捷项/目标/每日一句）统一存进 entities 表，
// data 为 JSON。服务端只做「存 + 同步 + 导出」，统计聚合全部由前端本地计算，
// 这样同步只有一条代码路径，新增实体类型不需要改表结构。
package store

import (
	"context"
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
	// TokenVer 令牌版本：改密码时 +1，旧令牌立即失效（否则 90 天有效期内的旧 JWT 仍然可用）。
	TokenVer int64 `json:"-"`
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
  rev INTEGER NOT NULL DEFAULT 0,
  token_ver INTEGER NOT NULL DEFAULT 0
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
	if _, err := s.db.Exec(schema); err != nil {
		return err
	}
	// 旧库没有 token_ver 列：CREATE TABLE IF NOT EXISTS 不会补列，必须显式补。
	return s.addColumnIfMissing("users", "token_ver", "INTEGER NOT NULL DEFAULT 0")
}

// addColumnIfMissing 幂等补列。SQLite 的 ALTER TABLE ADD COLUMN 不支持 IF NOT EXISTS，
// 重复执行会报 duplicate column，因此先查表结构再决定。
func (s *Store) addColumnIfMissing(table, column, decl string) error {
	rows, err := s.db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return err
	}
	found := false
	for rows.Next() {
		var (
			cid       int
			name      string
			ctype     string
			notnull   int
			dfltValue sql.NullString
			pk        int
		)
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dfltValue, &pk); err != nil {
			rows.Close()
			return err
		}
		if name == column {
			found = true
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	if found {
		return nil
	}
	_, err = s.db.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, column, decl))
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
	err := s.db.QueryRow(`SELECT id, username, pw_hash, created_at, rev, token_ver FROM users WHERE username=?`, name).
		Scan(&u.ID, &u.Username, &u.PwHash, &u.CreatedAt, &u.Rev, &u.TokenVer)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return u, err
}

// UserByID 按 ID 查询。
func (s *Store) UserByID(id int64) (*User, error) {
	u := &User{}
	err := s.db.QueryRow(`SELECT id, username, pw_hash, created_at, rev, token_ver FROM users WHERE id=?`, id).
		Scan(&u.ID, &u.Username, &u.PwHash, &u.CreatedAt, &u.Rev, &u.TokenVer)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return u, err
}

// UpdatePassword 修改密码并推进令牌版本，使此前签发的所有 JWT 立即失效。
func (s *Store) UpdatePassword(userID int64, pwHash string) error {
	_, err := s.db.Exec(`UPDATE users SET pw_hash=?, token_ver=token_ver+1 WHERE id=?`, pwHash, userID)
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
	// InvalidKeys 是全部被校验丢弃条目的 `kind:id`，覆盖所有实体类型。
	// 只回传 record id 会让分类/标签/快捷项被静默丢弃：前端按 pending key 清 dirty，
	// 服务端又没回执，本地保留、服务端永无、其他设备不可见。
	InvalidKeys []string `json:"invalidKeys"`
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
	res := &PushResult{Rejected: []Entity{}, Invalid: []string{}, InvalidKeys: []string{}}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	for _, c := range changes {
		if !acceptable(c) {
			// 静默 continue 会让前端清掉 dirty 标记，实体永远只留在本地。
			// 非法条目一律回传：record 额外回传 id（前端据此标为「时间异常」），
			// 全部类型回传 `kind:id`，前端据此保留本地数据并给出提示。
			if c.Kind == "record" && c.ID != "" {
				res.Invalid = append(res.Invalid, c.ID)
			}
			res.InvalidKeys = append(res.InvalidKeys, c.Kind+":"+c.ID)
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
//
// 实体查询与 `SELECT rev` 必须在**同一个读事务**里：分成两条独立语句时，
// 中间提交的一次写入会让 rev 前进而 changes 不含该实体，客户端把 lastRev
// 设成 res.rev 后就永久跳过这条增量（增量游标竞态）。MaxOpenConns(1) 只保证
// 语句串行，不保证两条语句看到同一个快照。
func (s *Store) Pull(userID, since int64) ([]Entity, int64, error) {
	tx, err := s.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()

	rows, err := tx.Query(`SELECT kind, id, data, updated_at, deleted, rev FROM entities
		WHERE user_id=? AND rev>? ORDER BY rev ASC`, userID, since)
	if err != nil {
		return nil, 0, err
	}
	out := []Entity{}
	for rows.Next() {
		var e Entity
		var data string
		var del int
		if err := rows.Scan(&e.Kind, &e.ID, &data, &e.UpdatedAt, &del, &e.Rev); err != nil {
			rows.Close()
			return nil, 0, err
		}
		e.Data = json.RawMessage(data)
		e.Deleted = del == 1
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, 0, err
	}
	// 同一事务里只能有一个打开的结果集，先关掉再查 rev。
	if err := rows.Close(); err != nil {
		return nil, 0, err
	}
	var rev int64
	if err := tx.QueryRow(`SELECT rev FROM users WHERE id=?`, userID).Scan(&rev); err != nil {
		return nil, 0, err
	}
	if err := tx.Commit(); err != nil {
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

// ForceImport 导入备份（合并语义）：忽略时间戳，一律以导入时刻覆盖备份中存在的实体，
// **不删除**备份里没有的实体。返回入库条数与被过滤掉的条数 —— 过滤只走 acceptable 一处，
// 计数才不会漏报。
func (s *Store) ForceImport(userID int64, changes []Change) (imported, skipped int, err error) {
	imported, skipped, _, err = s.importChanges(userID, changes, false)
	return imported, skipped, err
}

// ReplaceImport 导入备份（替换语义）：在合并的基础上，把备份中不存在的实体写成墓碑。
// 「恢复」必须是替换 —— 只 upsert 的话，备份之后新增的记录会残留在库里，
// 用户以为回到了备份时点，实际是备份 + 后续数据的混合体。
// 多余实体写成墓碑而非物理删除，其他设备才能同步到这次删除。
// 返回 removed：被置为删除的条数。
func (s *Store) ReplaceImport(userID int64, changes []Change) (imported, skipped, removed int, err error) {
	return s.importChanges(userID, changes, true)
}

// importChanges 导入备份。replace=true 时额外把「库里有、备份里没有」的实体置为墓碑。
// 全程单事务：替换恢复跨两个事务会留下「已合并但未清理」的中间态。
func (s *Store) importChanges(userID int64, changes []Change, replace bool) (imported, skipped, removed int, err error) {
	now := time.Now().UnixMilli()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, 0, 0, err
	}
	defer tx.Rollback()

	// 白名单收下备份里出现的**全部** (kind,id)，包括校验不通过的条目：
	// 非法条目只是写不进去，但备份确实提到了它 —— 若把它排除在白名单外，
	// 替换恢复会把服务端已有的同 id 实体一并删掉（一条脏备份行导致数据丢失）。
	keep := make(map[string]bool, len(changes))
	for _, c := range changes {
		keep[c.Kind+"\x00"+c.ID] = true
		if !acceptable(c) {
			skipped++
			continue
		}
		rev, err := nextRev(tx, userID)
		if err != nil {
			return 0, 0, 0, err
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
			return 0, 0, 0, err
		}
		imported++
	}

	if replace {
		// 已在同一事务里完成 upsert，此时库里是「备份 ∪ 原有」；不在白名单里的即多余实体。
		rows, err := tx.Query(`SELECT kind, id FROM entities WHERE user_id=? AND deleted=0`, userID)
		if err != nil {
			return 0, 0, 0, err
		}
		type ref struct{ kind, id string }
		var gone []ref
		for rows.Next() {
			var r ref
			if err := rows.Scan(&r.kind, &r.id); err != nil {
				rows.Close()
				return 0, 0, 0, err
			}
			if !keep[r.kind+"\x00"+r.id] {
				gone = append(gone, r)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return 0, 0, 0, err
		}
		// 同一事务里只能有一个打开的结果集，先关掉再写。
		if err := rows.Close(); err != nil {
			return 0, 0, 0, err
		}
		for _, r := range gone {
			rev, err := nextRev(tx, userID)
			if err != nil {
				return 0, 0, 0, err
			}
			if _, err := tx.Exec(`UPDATE entities SET deleted=1, updated_at=?, rev=? WHERE user_id=? AND kind=? AND id=?`,
				now, rev, userID, r.kind, r.id); err != nil {
				return 0, 0, 0, err
			}
		}
		removed = len(gone)
	}

	if err := tx.Commit(); err != nil {
		return 0, 0, 0, err
	}
	return imported, skipped, removed, nil
}
