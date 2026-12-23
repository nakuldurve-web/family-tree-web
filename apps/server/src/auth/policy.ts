/**
 * Sign-in and session policy: lifetimes and rate limits in one place.
 *
 * Brute-force budget for a 6-digit code: an attacker gets at most
 * CODE_MAX_ATTEMPTS guesses per code and verifyPerEmail guesses per hour across
 * codes (verifyPerEmailDaily per day), i.e. at most 30 guesses a day against
 * 10^6 codes. The same per-email limits let someone slow down a victim's
 * sign-in; that trade-off is accepted (the limits reset hourly).
 */

import { SESSION_MAX_AGE_DAYS } from '@ft/api-contract';

/** A sign-in code lives 10 minutes. */
export const CODE_TTL_MS = 10 * 60_000;
/** Verify attempts per code (wrong or right); a new code starts over. */
export const CODE_MAX_ATTEMPTS = 5;
/** Digits in a sign-in code. */
export const CODE_DIGITS = 6;

/** Sessions last 30 days … */
export const SESSION_TTL_MS = 30 * 24 * 3600_000;
/** … and are extended to a full lifetime when a request arrives with less than this left … */
export const SESSION_RENEW_BELOW_MS = SESSION_TTL_MS / 2;
/**
 * … but never beyond this long after the sign-in that created them (sessions.created_at),
 * however often they are renewed: a stolen token stops working within 90 days whatever its use.
 */
export const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_DAYS * 24 * 3600_000;
/** last_seen_at is written at most this often (it costs a D1 write). */
export const LAST_SEEN_RESOLUTION_MS = 3600_000;

export interface RateRule {
  /** Stable name: part of the counter key. */
  readonly name: string;
  readonly limit: number;
  readonly windowMs: number;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export const RATE_LIMITS = {
  /** Codes sent to one address. */
  startPerEmail: { name: 'start-email', limit: 5, windowMs: HOUR },
  /** Codes requested from one client (IPv4 address or IPv6 /64). Generous: Indian mobile carriers put many users behind one address. */
  startPerIp: { name: 'start-ip', limit: 50, windowMs: HOUR },
  /** Verify requests for one address, across codes. */
  verifyPerEmail: { name: 'verify-email', limit: 10, windowMs: HOUR },
  verifyPerEmailDaily: { name: 'verify-email-day', limit: 30, windowMs: DAY },
  /** Verify requests from one client. */
  verifyPerIp: { name: 'verify-ip', limit: 100, windowMs: HOUR },
  /** Google sign-in callbacks from one client (each may cost a call to Google's token endpoint). */
  googleCallbackPerIp: { name: 'google-callback-ip', limit: 50, windowMs: HOUR },
  /** Fetches of one user's own Google photo (one per page load, so generous). */
  googlePhotoPerUser: { name: 'google-photo-user', limit: 300, windowMs: HOUR },
  /** Trees one user creates (each is a Durable Object with storage and a daily alarm). */
  createTreePerUser: { name: 'tree-create-user', limit: 20, windowMs: DAY },
  /** Invites one user creates. */
  createInvitePerUser: { name: 'invite-create-user', limit: 200, windowMs: DAY },
  /** Messages one member sends to their trees' admins. */
  adminMessagePerUser: { name: 'admin-message-user', limit: 20, windowMs: DAY },
  /** Public invite previews and landing pages from one client (invite codes have 144 random bits; this limits scraping). */
  invitePreviewPerIp: { name: 'invite-preview-ip', limit: 60, windowMs: HOUR },
  /** Invite acceptances by one user. */
  acceptInvitePerUser: { name: 'invite-accept-user', limit: 30, windowMs: HOUR },
  /** Upload URLs one user asks for (a photo takes two: the photo and its thumbnail). */
  mediaUploadPerUser: { name: 'media-upload-user', limit: 1200, windowMs: HOUR },
  /** Photos one user copies from the old family site (each is one outbound fetch of up to 20 MiB). */
  fetchRemotePerUser: { name: 'media-fetch-remote-user', limit: 600, windowMs: HOUR },
  /** Exports one user makes (each projects the whole tree). */
  exportPerUser: { name: 'export-user', limit: 30, windowMs: HOUR },
  /** Imports one user attempts (each sends up to MAX_IMPORT_BODY_BYTES and is checked in full). */
  importPerUser: { name: 'tree-import-user', limit: 20, windowMs: HOUR },
  /** Public removal requests from one client. */
  removalPerIp: { name: 'removal-ip', limit: 5, windowMs: HOUR },
  /** Removal requests naming one tree hint (stops flooding one tree's admins with email). */
  removalPerHint: { name: 'removal-hint', limit: 20, windowMs: DAY },
} as const satisfies Record<string, RateRule>;
