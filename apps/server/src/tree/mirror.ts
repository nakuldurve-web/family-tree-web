/**
 * The D1 mirror of a tree's governance. The TreeDO is the only writer of its
 * tree's memberships rows, its trees row's name and owner, and its audit rows
 * (apart from the rows the Worker writes when it creates or deletes the tree).
 *
 * Each commit that changes members, claims or settings yields one outbox row
 * (written in the commit's SQLite transaction) holding a MirrorPayload; the
 * flusher writes it to D1 in one batch and deletes it. Every write is guarded so
 * it can be repeated and reordered safely:
 * - memberships: upserted only when the payload's seq is higher than the row's
 *   updated_seq; removed members keep a tombstone (removed_at) for that reason;
 * - trees: name and owner only when the seq is higher than mirror_seq;
 * - audit_log: deduplicated on "<tree>:<seq>:<n>", and written whatever the
 *   tree's status (the table has no foreign keys, so a late row for a deleted
 *   tree cannot fail; it joins the tree's other audit rows);
 * - no membership or trees row is written for a deleted (or missing) tree, and
 *   member rows only for live users (so no write can fail on a foreign key and
 *   block the outbox, and a late write cannot bring back the memberships of a
 *   deleted account).
 *
 * A member row skipped because the account was deleted means the deletion
 * never reached this tree (it finds trees through these rows): the batch also
 * reports such accounts, and the TreeDO then takes them out itself
 * (TreeDO.removeUser's batch). A daily check (deletedAccounts) catches the
 * remaining race, a row written just before the deletion read the rows.
 */
import type { ClaimStatus, Member, Role } from '@ft/core';
import type { CommitInput } from '@ft/tree-engine';
import { MAX_NAME } from '@ft/api-contract';

export interface MirrorMember {
  userId: string;
  role: Role;
  personId: string | null;
  removed: boolean;
}

export interface MirrorClaim {
  id: string;
  personId: string;
  userId: string;
  status: ClaimStatus;
}

export interface AuditEntry {
  action: string;
  detail: Record<string, unknown>;
}

export interface MirrorPayload {
  /** The op-log seq this payload reflects. */
  seq: number;
  /** Commit time (epoch ms). */
  at: number;
  /** The user the commit is attributed to (null for none). */
  actor: string | null;
  /** The changed members, as they are after the commit. */
  members: MirrorMember[];
  /** The changed claims, as they are after the commit. */
  claims: MirrorClaim[];
  /** The tree's new name, when it changed. */
  name?: string;
  /** The tree's new owner, when ownership moved. */
  owner?: string;
  audit?: AuditEntry[];
}

const isActive = (m: Member | null | undefined): m is Member => !!m && m.removedAt === undefined;

/** The mirror payload of a commit, or null when it changed no governance. */
export function mirrorPayloadOf(c: CommitInput, at: number): MirrorPayload | null {
  const seq = c.entry.seq;
  const members: MirrorMember[] = [];
  const claims: MirrorClaim[] = [];
  const audit: AuditEntry[] = [];
  let owner: string | undefined;
  for (const ch of c.changes) {
    if (ch.entity === 'member') {
      const value = ch.value as Member | null;
      const previous = ch.previous as Member | null;
      const last = value ?? previous;
      if (!last) continue;
      members.push({ userId: ch.id, role: last.role, personId: value?.personId ?? null, removed: !isActive(value) });
      if (!isActive(previous) && isActive(value)) audit.push({ action: 'member.added', detail: { userId: ch.id, role: value.role, seq } });
      else if (isActive(previous) && !isActive(value)) audit.push({ action: 'member.removed', detail: { userId: ch.id, seq } });
      else if (isActive(previous) && isActive(value) && previous.role !== value.role) {
        audit.push({ action: 'member.role', detail: { userId: ch.id, from: previous.role, to: value.role, seq } });
      }
      if (isActive(value) && value.role === 'owner' && previous?.role !== 'owner') owner = ch.id;
    } else if (ch.entity === 'claim') {
      const value = ch.value as { id: string; personId: string; userId: string; status: ClaimStatus } | null;
      const previous = ch.previous as { status: ClaimStatus } | null;
      if (!value) continue;
      claims.push({ id: value.id, personId: value.personId, userId: value.userId, status: value.status });
      if (previous?.status !== value.status) {
        audit.push({ action: `claim.${value.status}`, detail: { claimId: value.id, personId: value.personId, userId: value.userId, seq } });
      }
    }
  }
  let name: string | undefined;
  if (c.settings) {
    const { value, previous } = c.settings;
    if (value.name !== previous.name) name = value.name;
    const changed = (Object.keys({ ...previous, ...value }) as Array<keyof typeof value>).filter(
      (k) => JSON.stringify(value[k]) !== JSON.stringify(previous[k]),
    );
    if (changed.length > 0) audit.push({ action: changed.length === 1 && changed[0] === 'name' ? 'tree.renamed' : 'tree.settings', detail: { keys: changed, seq } });
  }
  if (members.length === 0 && claims.length === 0 && name === undefined && audit.length === 0) return null;
  return {
    seq,
    at,
    actor: c.entry.actor ?? null,
    members,
    claims,
    ...(name !== undefined ? { name } : {}),
    ...(owner !== undefined ? { owner } : {}),
    ...(audit.length ? { audit } : {}),
  };
}

/** The payload for a new tree: its initial members, at seq 0 (a restored tree: at its head seq). */
export function initialPayload(members: Member[], at: number, seq = 0): MirrorPayload {
  return {
    seq,
    at,
    actor: null,
    members: members.map((m) => ({ userId: m.userId, role: m.role, personId: m.personId ?? null, removed: !isActive(m) })),
    claims: [],
  };
}

const UPSERT_MEMBER = `INSERT INTO memberships (tree_id, user_id, role, person_id, updated_seq, removed_at)
SELECT ?1, ?2, ?3, ?4, ?5, ?6
WHERE EXISTS (SELECT 1 FROM trees WHERE id = ?1 AND status <> 'deleted') AND EXISTS (SELECT 1 FROM users WHERE id = ?2 AND deleted_at IS NULL)
ON CONFLICT (tree_id, user_id) DO UPDATE SET
  role = excluded.role, person_id = excluded.person_id, updated_seq = excluded.updated_seq, removed_at = excluded.removed_at
WHERE excluded.updated_seq > memberships.updated_seq`;

const UPDATE_TREE = `UPDATE trees SET
  name = CASE WHEN ?2 IS NOT NULL AND length(?2) BETWEEN 1 AND ${MAX_NAME} THEN ?2 ELSE name END,
  owner_user_id = coalesce((SELECT id FROM users WHERE id = ?3), owner_user_id),
  mirror_seq = ?4
WHERE id = ?1 AND status <> 'deleted' AND mirror_seq < ?4`;

const INSERT_AUDIT = `INSERT INTO audit_log (at, actor_user_id, tree_id, action, detail_json, dedupe_key) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`;

/** Ids among a JSON array of user ids whose accounts were deleted. */
const DELETED_ACCOUNTS = `SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NOT NULL`;

/**
 * Which of `userIds` belong to deleted accounts. The TreeDO asks after every
 * membership write and once a day: account deletion finds a user's trees
 * through the memberships mirror, so a tree whose mirror lagged (a D1 outage,
 * a backlog, or a write that landed just before the deletion read the rows)
 * would otherwise keep a deleted account as a member, name and claim included.
 */
export async function deletedAccounts(db: D1Database, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const r = await db.prepare(DELETED_ACCOUNTS).bind(JSON.stringify(userIds)).all<{ id: string }>();
  return r.results.map((x) => x.id);
}

/** The D1 statements of one payload (applied in one batch, i.e. atomically). */
export function mirrorStatements(db: D1Database, treeId: string, p: MirrorPayload): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (const m of p.members) {
    out.push(db.prepare(UPSERT_MEMBER).bind(treeId, m.userId, m.role, m.personId, p.seq, m.removed ? p.at : null));
  }
  if (p.name !== undefined || p.owner !== undefined) {
    out.push(db.prepare(UPDATE_TREE).bind(treeId, p.name ?? null, p.owner ?? null, p.seq));
  }
  (p.audit ?? []).forEach((a, i) => {
    out.push(db.prepare(INSERT_AUDIT).bind(p.at, p.actor, treeId, a.action.slice(0, 64), JSON.stringify(a.detail), `${treeId}:${p.seq}:${i}`));
  });
  return out;
}

/**
 * Writes one payload in one batch. Returns the payload's members whose
 * accounts were deleted (their rows were skipped), read in the same batch.
 */
export async function writeMirrorPayload(db: D1Database, treeId: string, p: MirrorPayload): Promise<string[]> {
  const statements = mirrorStatements(db, treeId, p);
  if (statements.length === 0) return [];
  const members = p.members.map((m) => m.userId);
  if (members.length === 0) {
    await db.batch(statements);
    return [];
  }
  const results = await db.batch<{ id: string }>([...statements, db.prepare(DELETED_ACCOUNTS).bind(JSON.stringify(members))]);
  return (results[results.length - 1]?.results ?? []).map((x) => x.id);
}
