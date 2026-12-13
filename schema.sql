CREATE TABLE IF NOT EXISTS shortcut_bleeps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  shift_count INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_role_time ON shortcut_bleeps (role, created_at);
