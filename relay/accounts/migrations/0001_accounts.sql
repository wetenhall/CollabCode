CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE identities (
  provider TEXT NOT NULL CHECK(provider IN ('google','github')),
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY(provider,subject),
  UNIQUE(user_id,provider)
);
CREATE TABLE sessions (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  created INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE TABLE signins (
  hash TEXT PRIMARY KEY, provider TEXT NOT NULL, challenge TEXT NOT NULL,
  browser TEXT NOT NULL, port INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE tickets (
  hash TEXT PRIMARY KEY, challenge TEXT NOT NULL,
  provider TEXT NOT NULL, subject TEXT NOT NULL, name TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE friendships (
  sender TEXT NOT NULL REFERENCES users(id),
  recipient TEXT NOT NULL REFERENCES users(id),
  accepted INTEGER NOT NULL DEFAULT 0,
  CHECK(sender <> recipient), PRIMARY KEY(sender,recipient)
);
CREATE UNIQUE INDEX one_pair ON friendships(min(sender,recipient),max(sender,recipient));
CREATE INDEX received ON friendships(recipient);
CREATE TABLE bookmarks (
  owner TEXT NOT NULL REFERENCES users(id), repo TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY(owner,repo)
);
CREATE TABLE shared_links (
  owner TEXT NOT NULL, repo TEXT NOT NULL, recipient TEXT NOT NULL REFERENCES users(id),
  FOREIGN KEY(owner,repo) REFERENCES bookmarks(owner,repo) ON DELETE CASCADE,
  PRIMARY KEY(owner,repo,recipient)
);
CREATE INDEX inbox ON shared_links(recipient);
CREATE TRIGGER unfriend AFTER DELETE ON friendships BEGIN
  DELETE FROM shared_links WHERE (owner=OLD.sender AND recipient=OLD.recipient)
    OR (owner=OLD.recipient AND recipient=OLD.sender);
END;
