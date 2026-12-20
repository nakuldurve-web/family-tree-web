-- Stage 3: invites with ids (listing and revocation), account deletion and
-- removal-request lookups.

-- A non-secret id per invite (the code itself is never stored, only its hash),
-- used by listInvites / revokeInvite and in audit entries.
ALTER TABLE invites ADD COLUMN id TEXT;
CREATE UNIQUE INDEX invites_id ON invites (id) WHERE id IS NOT NULL;
-- Account deletion revokes the invites a user created.
CREATE INDEX invites_created_by ON invites (created_by);
-- Account deletion finds every membership row of a user, tombstones included
-- (memberships_user already covers user_id lookups).
