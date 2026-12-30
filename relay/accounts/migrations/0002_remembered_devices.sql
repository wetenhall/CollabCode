CREATE TABLE remembered_devices (
  id TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(hash) ON UPDATE CASCADE ON DELETE CASCADE,
  platform TEXT NOT NULL
);
CREATE INDEX sessions_account ON sessions(user_id, expires);
