/** Accounts in D1 `users`. */
import { DEFAULT_DISPLAY_NAME, type MeUser } from '@ft/api-contract';

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  locale: string;
  country: string | null;
}

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  locale: string;
  country: string | null;
}

export const USER_COLUMNS = 'id, email, display_name, locale, country';

export function userFromRow(r: UserRow): UserRecord {
  return { id: r.id, email: r.email, displayName: r.display_name, locale: r.locale, country: r.country };
}

/** The account as the API shows it to its owner. */
export function meUser(u: UserRecord): MeUser {
  return { id: u.id, email: u.email, displayName: u.displayName, locale: u.locale, ...(u.country ? { country: u.country } : {}) };
}

/**
 * The display name of a new account that chose none: a neutral placeholder.
 * Never derived from the address (its local part can be a phone number or a
 * full name the user did not choose to show to their relatives).
 */
export function defaultDisplayName(): string {
  return DEFAULT_DISPLAY_NAME;
}

export async function findLiveUserByEmail(db: D1Database, email: string): Promise<UserRecord | null> {
  const row = await db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ? AND deleted_at IS NULL`).bind(email).first<UserRow>();
  return row ? userFromRow(row) : null;
}

/**
 * The live account for `email`, created on first sign-in (named
 * `defaults.displayName` when the client sent one, else the neutral default).
 * Safe under concurrency: the insert yields to an account created in the meantime.
 */
export async function findOrCreateUser(
  db: D1Database,
  email: string,
  defaults: { locale: string; country: string | null; displayName?: string },
  now: number,
): Promise<{ user: UserRecord; created: boolean }> {
  const existing = await findLiveUserByEmail(db, email);
  if (existing) return { user: existing, created: false };
  const id = crypto.randomUUID();
  const inserted = await db
    .prepare(
      `INSERT INTO users (id, email, display_name, locale, country, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (email) WHERE deleted_at IS NULL DO NOTHING
       RETURNING ${USER_COLUMNS}`,
    )
    .bind(id, email, defaults.displayName ?? defaultDisplayName(), defaults.locale, defaults.country, now)
    .first<UserRow>();
  if (inserted) return { user: userFromRow(inserted), created: true };
  const raced = await findLiveUserByEmail(db, email);
  if (!raced) throw new Error('could not create or find the account');
  return { user: raced, created: false };
}
