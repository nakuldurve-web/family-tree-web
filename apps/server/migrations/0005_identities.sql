-- External sign-in identities (Google), linked to accounts.
-- (provider, subject) is the provider's stable account id (OpenID Connect `sub`); an
-- identity signs in to its account even after the provider's address changes. `email` is
-- the provider's verified address at the last sign-in (personal data: account deletion
-- deletes the user's rows; accounts are never hard-deleted, so ON DELETE CASCADE is only a
-- backstop).
CREATE TABLE user_identities (
  provider TEXT NOT NULL CHECK (provider IN ('google')),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email TEXT CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
) STRICT, WITHOUT ROWID;
CREATE INDEX user_identities_user ON user_identities (user_id);
