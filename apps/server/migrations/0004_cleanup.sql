-- Scheduled cleanup (src/scheduled.ts) and the absolute session lifetime.

-- Sessions end SESSION_MAX_AGE_MS after sign-in (created_at), whatever their
-- renewals: the sweep finds them by creation time.
CREATE INDEX sessions_created ON sessions (created_at);

-- Invites expired or revoked more than 30 days ago are deleted by the sweep.
CREATE INDEX invites_expires ON invites (expires_at);
CREATE INDEX invites_revoked ON invites (revoked_at) WHERE revoked_at IS NOT NULL;
