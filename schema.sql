-- 家务清单数据库结构（Cloudflare D1 / SQLite）

CREATE TABLE IF NOT EXISTS chores (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT '未分类',
  interval_days INTEGER NOT NULL DEFAULT 7,
  note          TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS completions (
  id           TEXT PRIMARY KEY,
  chore_id     TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  FOREIGN KEY (chore_id) REFERENCES chores (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_completions_chore_date
  ON completions (chore_id, completed_at DESC);

-- 同一项家务同一天只允许一条记录
CREATE UNIQUE INDEX IF NOT EXISTS idx_completions_chore_day
  ON completions (chore_id, completed_at);
