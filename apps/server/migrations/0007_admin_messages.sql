-- Messages from a tree's members to its owner and admins ("Message the admin").
-- They hold what someone typed, so they go when an admin marks them done, when the
-- tree or the sender's account is deleted, and by the sweep after half a year.
CREATE TABLE admin_messages (
  id TEXT PRIMARY KEY,
  tree_id TEXT NOT NULL REFERENCES trees (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  person_id TEXT,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX admin_messages_tree ON admin_messages (tree_id, created_at);
CREATE INDEX admin_messages_user ON admin_messages (user_id);
CREATE INDEX admin_messages_created ON admin_messages (created_at);
