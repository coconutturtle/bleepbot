DROP TABLE IF EXISTS bleep_events;
DROP TABLE IF EXISTS bleeps;
DROP TABLE IF EXISTS chat_state;

CREATE TABLE bleeps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  extension TEXT NOT NULL,
  source TEXT,
  repeat_count INTEGER DEFAULT 1,
  status TEXT DEFAULT 'open',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  closed_at DATETIME
);

CREATE TABLE bleep_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bleep_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE chat_state (
  chat_id INTEGER PRIMARY KEY,
  queue_message_id INTEGER,
  last_repeat_bleep_id INTEGER
);
