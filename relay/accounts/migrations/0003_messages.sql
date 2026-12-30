CREATE TABLE direct_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL REFERENCES users(id),
  recipient TEXT NOT NULL REFERENCES users(id),
  sent INTEGER NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
  CHECK(sender <> recipient)
);
CREATE INDEX direct_inbox ON direct_messages(recipient,sender,id);
CREATE TRIGGER clear_messages AFTER DELETE ON friendships BEGIN
  DELETE FROM direct_messages WHERE (sender=OLD.sender AND recipient=OLD.recipient)
    OR (sender=OLD.recipient AND recipient=OLD.sender);
END;
