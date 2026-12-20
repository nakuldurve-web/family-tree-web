-- D1 "accounts": everything that is not inside a single tree (plan §6.2).
-- Times are epoch milliseconds. Ids are opaque strings matching the wire id rule.
-- Personal data kept here: users (email, display name, locale, country),
-- sessions (user agent), email_codes (email, for at most CODE_TTL_MS), consents,
-- removal_requests (requester contact). rate_limits keys are HMACs, never plain
-- emails or IPs.

-- Accounts. An email belongs to at most one live account - a deleted account
-- keeps its row (deleted_at set - deletion scrubs the personal fields) so that
-- authored tree content can still say "former member", and the address may
-- sign up again as a new account.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  display_name TEXT NOT NULL CHECK (length(display_name) <= 200),
  locale TEXT NOT NULL DEFAULT 'en' CHECK (length(locale) BETWEEN 2 AND 35),
  country TEXT CHECK (country IS NULL OR (length(country) = 2 AND country = upper(country))),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;
CREATE UNIQUE INDEX users_email_live ON users (email) WHERE deleted_at IS NULL;

-- One pending sign-in code per address - a new code replaces the old one.
-- code_hash = hex HMAC-SHA256(SESSION_SECRET, "<email>|<code>").
CREATE TABLE email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX email_codes_expires ON email_codes (expires_at);

-- Sessions: id = hex SHA-256 of the bearer/cookie token (the token itself is never stored).
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 256)
) STRICT, WITHOUT ROWID;
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- Tree directory. The tree's data lives in its TreeDO (idFromName(id)).
CREATE TABLE trees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  owner_user_id TEXT NOT NULL REFERENCES users (id),
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'family')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX trees_owner ON trees (owner_user_id);

-- Mirror of each TreeDO's members, for listing and routing. Written only by the
-- TreeDO (updated_seq = the op-log seq the row reflects, so stale writes lose).
CREATE TABLE memberships (
  tree_id TEXT NOT NULL REFERENCES trees (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'contributor', 'viewer')),
  person_id TEXT,
  updated_seq INTEGER NOT NULL DEFAULT 0 CHECK (updated_seq >= 0),
  PRIMARY KEY (tree_id, user_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX memberships_user ON memberships (user_id);

-- Invites: only a hash of the code is stored (the code travels in the link).
CREATE TABLE invites (
  code_hash TEXT PRIMARY KEY,
  tree_id TEXT NOT NULL REFERENCES trees (id) ON DELETE CASCADE,
  person_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'contributor', 'viewer')),
  created_by TEXT NOT NULL REFERENCES users (id),
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  auto_approve INTEGER NOT NULL DEFAULT 0 CHECK (auto_approve IN (0, 1)),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT, WITHOUT ROWID;
CREATE INDEX invites_tree ON invites (tree_id);

-- Consent records (append-only): terms, privacy notice, special fields, marketing, ads.
CREATE TABLE consents (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 64),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 64),
  granted INTEGER NOT NULL CHECK (granted IN (0, 1)),
  tree_id TEXT,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX consents_user ON consents (user_id, purpose, at);

-- Removal requests from members and non-members (plan §7.6). tree_id is set
-- once the hint (invite code or tree id) has been resolved.
CREATE TABLE removal_requests (
  id TEXT PRIMARY KEY,
  tree_hint TEXT NOT NULL,
  tree_id TEXT REFERENCES trees (id),
  person_description TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  requester_contact TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in-review', 'resolved', 'rejected')),
  created_at INTEGER NOT NULL,
  due_at INTEGER,
  updated_at INTEGER
) STRICT;
CREATE INDEX removal_requests_tree ON removal_requests (tree_id, status);
CREATE INDEX removal_requests_status ON removal_requests (status, created_at);

-- Billing (phase 4 placeholder).
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  tree_id TEXT NOT NULL REFERENCES trees (id),
  payer_user_id TEXT NOT NULL REFERENCES users (id),
  provider TEXT NOT NULL CHECK (provider IN ('razorpay', 'stripe')),
  provider_ref TEXT NOT NULL,
  status TEXT NOT NULL,
  period_end INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX subscriptions_tree ON subscriptions (tree_id);
CREATE UNIQUE INDEX subscriptions_provider_ref ON subscriptions (provider, provider_ref);

-- Fixed-window counters, one row per key (the window restarts in place).
-- key = "<rule>:<hex HMAC of the subject>".
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0)
) STRICT, WITHOUT ROWID;
CREATE INDEX rate_limits_window ON rate_limits (window_start);

-- Audit log of admin actions, removal requests and account events. No foreign
-- keys: entries outlive the rows they mention.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_user_id TEXT,
  tree_id TEXT,
  action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json))
) STRICT;
CREATE INDEX audit_log_tree ON audit_log (tree_id, at);
CREATE INDEX audit_log_actor ON audit_log (actor_user_id, at);
