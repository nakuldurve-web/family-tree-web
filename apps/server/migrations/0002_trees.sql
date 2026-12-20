-- Stage 2: trees hosted by TreeDOs, and the D1 mirror of their governance.

-- When the tree was deleted (status 'deleted'; deletion also scrubs the name).
ALTER TABLE trees ADD COLUMN deleted_at INTEGER;
-- Op-log seq of the TreeDO that the name and owner reflect: mirror writes with
-- a lower seq lose, so late or repeated flushes cannot roll the row back.
ALTER TABLE trees ADD COLUMN mirror_seq INTEGER NOT NULL DEFAULT 0 CHECK (mirror_seq >= 0);

-- A removed member keeps a tombstone (removed_at set, updated_seq = the seq of
-- the removal) so an older mirror write arriving late cannot resurrect them.
-- Listings filter on removed_at IS NULL.
ALTER TABLE memberships ADD COLUMN removed_at INTEGER;

-- Audit rows written by retried mirror flushes are deduplicated on this key
-- ("<tree>:<seq>:<n>").
ALTER TABLE audit_log ADD COLUMN dedupe_key TEXT;
CREATE UNIQUE INDEX audit_log_dedupe ON audit_log (dedupe_key) WHERE dedupe_key IS NOT NULL;
