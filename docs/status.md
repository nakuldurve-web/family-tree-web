# Status

As of 21 December 2026. The plan is `docs/implementation-plan.md`; this file says what
exists, how to run it, and what is still open.

Phases 0, 1 and 2 of the plan are built: the shared packages, the India pack and the
server. A first web app (`apps/web`, Phase 3) is built too; how to deploy it to a free
`workers.dev` address is in `docs/deploy-staging.md`. There is no mobile app or payment integration yet. All 13 workspace
packages type-check and their tests pass (3,885 tests, one opt-in benchmark skipped).

## Packages

Test counts are from `pnpm -r --workspace-concurrency=1 test` on 21 December 2026.

| Package | Path | Tests |
|---|---|---|
| `@ft/dates` | `packages/dates` | 156 |
| `@ft/core` | `packages/core` | 237 |
| `@ft/api-contract` | `packages/api-contract` | 519 |
| `@ft/kinship` | `packages/kinship` | 333 |
| `@ft/layout` | `packages/layout` | 104 |
| `@ft/names` | `packages/names` | 287 |
| `@ft/packs` | `packages/packs` | 301 |
| `@ft/tree-engine` | `packages/tree-engine` | 125 (+1 skipped benchmark) |
| `@ft/sync` | `packages/sync` | 197 |
| `@ft/pack-india` | `packs/india` | 848 |
| `@ft/import-export` | `packages/import-export` | 191 |
| `@ft/server` | `apps/server` | 355 |
| `@ft/web` | `apps/web` | 232 (+ manual browser tests: `pnpm --filter @ft/web e2e`, `e2e:import`, `e2e:explorer`, `e2e:photos`, `e2e:tidy`, `e2e:profile`, `e2e:terms` and `e2e:branches`) |

**`@ft/dates`.** `FamilyDate` keeps the calendar a date was given in, its precision and the
original text. It has Gregorian and Hindu engines, the Hindu one in both amanta and
purnimanta naming. Tithi comes from `astronomy-engine` sun and moon longitudes with Lahiri
ayanamsa, at sunrise or aparahna, for a reference location. It handles adhik and kshaya
months and kshaya and vriddhi tithis. Recurrence rules cover yearly Gregorian, yearly
tithi, Nth anniversary and fixed observances (Pitru Paksha, Sarva Pitri Amavasya). Dates
can be parsed and formatted. Hijri, Hebrew and East Asian lunar calendars are declared but
throw `CalendarNotAvailableError`.

**`@ft/core`.** The domain model: persons, names, unions, parent links, ties, events,
attributes, places, media, notes, term overrides, members, claims, suggestions and
settings. It provides the invariants (`validateState`), pure `applyOp` with inverses for
undo, hybrid logical clocks, graph queries, and `authorize`, which applies an op, turns it
into a suggestion or denies it according to role, authorship, blind-write, minors and
claim rules. Per-viewer projection is `projectState` and `projectOp`. Property tests cover
the model, authorization and projection closure.

**`@ft/api-contract`.** zod schemas for every record, op, state snapshot and sync message,
plus the REST `ROUTES` table (paths, auth, request and response schemas) and shared limits
(sizes, rate limits, clock skew, session lifetime). The server's router and the clients
both use it.

**`@ft/kinship`.** Finds relationship paths (blood preferred, every path kept when there is
pedigree collapse) and normalizes them into steps with sex, relative age, link kind and
union kind/status. It matches ordered pack rules, applies family and personal overrides
first, and falls back to a composed description in the viewer's language. It answers both
directions. Rules can be marked `describe` to force a description. Engagements are a union
kind with their own fallback words.

**`@ft/names`.** Typed name parts in several scripts, display patterns with parts computed
from links (for example the Marathi father's or husband's given name), transliteration
between Indic scripts and Latin (`@indic-transliteration/sanscript`), and an in-memory
cross-script person search.

**`@ft/packs`.** The culture-pack schema (zod) and semantic checks (`checkPack`): every
rule resolves, every variant can describe any path, and reminders only use declared
calendars. Also a registry with variant resolution, field definitions with sensitivity,
inheritance and region rules, privacy defaults, and `upcomingReminders`.

**`@ft/pack-india`.** Variants `mr` (amanta), `hi` (purnimanta) and `en-IN`. There are 182
kinship rules, each with review status and confidence per variant, including draft
engagement rules. Fields are gotra, kuldevi, kuldevata and native place; caste is
deliberately absent. It also has name patterns, privacy defaults and 7 reminders: birthdays by Gregorian
date or tithi, shraddha, death and wedding anniversaries, Pitru Paksha and Sarva Pitri
Amavasya. `REVIEW.md` lists every term for native
speakers, with 16 open questions. Golden tests use fictional families.

**`@ft/layout`.** Renderer-agnostic positions and edges for descendants, ancestors,
hourglass and neighbourhood views. Couples are drawn as units, multiple unions side by
side, non-birth parents as their own group, and a person reached twice is drawn once.

**`@ft/tree-engine`.** The authoritative engine for one tree, with no platform
dependencies. It handles authorization through `core`, the op log and outcomes,
suggestions, server-side undo from stored inverses, per-viewer projection of ops and
snapshots (chunked when large), catch-up on reconnect, and hibernation restore. Abuse
limits are the clock-skew bound, per-connection op and rejection budgets carried across
reconnects, a per-member cap on stored rejections, and history pruning with a floor.
Storage is a port (`TreeStorePort`), with `MemoryTreeStore` for tests. The projection
shadow check runs always, on a sample, or never.

**`@ft/sync`.** The local-first client (`SyncClient`): optimistic local ops, a pending
queue replayed on server state, acks and rejects, catch-up and snapshots, undo, and
persistence through a `SyncStorage` adapter. Only `MemoryStorage` exists so far; IndexedDB
or OPFS and expo-sqlite adapters come with the apps. `WebSocketTransport` speaks the
server's sync endpoint with reconnect and backoff. `@ft/sync/testing` has a reference
server built on `tree-engine` and a loopback transport. Property tests check convergence.

**`@ft/import-export`.** A lossless JSON backup format, GEDCOM 7.0 and 5.5.1 import and
GEDCOM 7.0 export (with extensions for tithi dates, ties and multi-script names), and the
legacy family-site workbook importer with a review report. `migrate-legacy.ts` is the
one-off command-line migration; it refuses to write personal data inside the git tree.
`toImportRecords` turns an imported state into the records the import route takes.
`@ft/import-export/portable` is the exceljs-free subset that the Worker and the web app's
import chunk bundle.

## Server (`apps/server`)

A single Cloudflare Worker (Hono plus a router driven by the contract) with one `TreeDO`
Durable Object per tree on SQLite storage, D1 for accounts and R2 for media and backups.
Built so far:
- **Accounts:** email one-time-code sign-in. Sessions last 30 days sliding and 90 days at
  most, by cookie or bearer token. There is logout and logout everywhere (both close the
  session's sync sockets), profile updates (`POST /me`), and account deletion with erasure
  of self-only data. "Sign in with Google" links a Google identity to the account and keeps
  the address of its profile picture, refreshed at every Google sign-in and erased with the
  account. `GET /me/google-photo` hands the picture to its owner only; the address itself is
  never sent to a client.
- **Trees:** trees, members and roles. Invites are stored as hashes, with an optional
  person and auto-approve, and have landing pages with Open Graph tags.
- **Sync and media:** the sync WebSocket with hibernation, the D1 membership mirror
  (outbox with retries), and private media through short-lived signed upload and download
  URLs. A photo can carry a thumbnail (`MediaItem.thumb`: a second upload bound to the
  photo at commit, counted in the quota, purged and erased with it; `GET
  …/media/:mediaId/url?variant=thumb`). `POST /trees/:id/media/fetch-remote` (owner and
  admins, 600 an hour each) fetches one photo from the old family site's hosts for "Copy
  photos from the old site": https only, an exact-host allowlist (the old R2 bucket,
  `drive.google.com`, `drive.usercontent.google.com`) plus `lh<digit>.googleusercontent.com`
  and `*.storage.live.com`, no credentials or ports, at most 3 redirects each checked
  again, 20 s, 20 MB, image types by their first bytes, the address never logged.
- **Requests and billing:** export (JSON or GEDCOM), import of a family file into a new,
  empty tree (`POST /trees/:id/import`, owner only, records converted in the browser, up to
  16 MB), the order that file listed brothers and sisters in (`GET /trees/:id/import-order`,
  read from the history for trees imported before ranks were kept), the public removal-request form, and a checkout route that answers 'unavailable'.
- **Background work:** an hourly cron sweeps D1. A daily per-tree alarm writes a backup to
  R2 (newest 30 kept), prunes history by plan, purges deleted media after 30 days and
  checks socket sessions.
- **Operations:** an audit log, rate limits, CSRF and CORS checks, and staging and
  production Wrangler environments with config tests.

`check:bundle` passes at 1029.1 KiB raw and 252.3 KiB gzip. CI (`.github/workflows/ci.yml`)
runs install, typecheck, tests and the bundle check on every push and pull request. Details
are in `apps/server/README.md`.

## Running it

Prerequisites: Node 20 or later (CI uses 22) and pnpm 10 (`packageManager` in
`package.json`).

```sh
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm -r --workspace-concurrency=1 test     # = pnpm test; one package at a time
```

To work on one package, run `cd packages/<name> && npx vitest run && npx tsc --noEmit -p .`.
The server's tests run inside workerd through `@cloudflare/vitest-plugin` (Vitest 4) and
apply the D1 migrations themselves. Run them with `cd apps/server && npx vitest run`.
Property tests take run counts from environment variables such as `FC_RUNS`, `AUTH_RUNS`,
`MODEL_RUNS`, `ENGINE_RUNS`, `LEAK_RUNS` and `SYNC_RUNS`. The tree-engine benchmark runs
only with `ENGINE_BENCH=1`.

To run the server locally (no Cloudflare account needed; sign-in codes are printed to the
console):

```sh
cd apps/server
cp .dev.vars.example .dev.vars        # set SESSION_SECRET (32+ random characters)
pnpm run db:migrate:local
pnpm run dev                          # http://localhost:8787
pnpm run check:bundle                 # deployability and bundle size
```

## Known limitations

- No email provider: deployed sign-in answers 503. Locally, codes go to the console.
- No payment provider: checkout answers 'unavailable'. Plan changes are not wired to webhooks.
- No reminder emails or notifications. The cron only sweeps D1.
- No Apple sign-in.
- Kinship words can be corrected on a person's card, for the whole tree (editors; a contributor's is reviewed) or for oneself, one relationship and one language at a time. There is no list of all corrections yet, and a correction does not depend on who is speaking (a brother and a sister get the same word). Elder and younger share a correction except where the pack's own words differ.
- A Google photo appears only after a Google sign-in made since this was added (earlier sign-ins kept no picture), and the app never has one for relatives who have not signed in themselves. Someone who changes their picture at Google sees the new one after signing in with Google again; a copy already saved to a tree stays as it is. Google also names a picture for accounts without one (a coloured initial), which cannot be told apart.
- No full-text search on the server (FTS5). Search exists only client-side in `@ft/names`.
- No public kinship finder (Phase 1b).
- "Tidy up": skipping an item, confirming a marriage as current or keeping a nickname is remembered on that device only (the model has no "reviewed" mark), so other admins still see those items. A person note with its own audience, or whose person's places are shown to different people than their notes, is not offered for "Lives in". "Birth dates" lists people without one; a date an admin has hidden on one person looks missing to an editor (their copy does not say it is hidden). Name proposals are heuristics to be checked; birth/married is decided from the spouse's and parents' surnames and given names. Changes rejected later by the server still show as a toast behind the dialog.
- Imports bring no photos themselves; the old site's photos are copied afterwards with "Copy photos from the old site" (right after the import, or later from the Tree menu: the spreadsheet is read again and its people matched by names, parents, spouses and sex, with a review list). The family has not been moved over yet; `docs/deploy-staging.md` ("Importing your family" and "Copy photos from the old site") says how.
- Photos: only photos (no documents or video in the app yet); every photo is re-encoded as a JPEG of at most 2048 px (a HEIC file only where the browser can decode it; otherwise an explanation); the copy runs only while its window is open; the default profile photo of a person whose photos were copied together is the one that finished first; reviewers of a contributor's suggested photo see the full file (no thumbnail).
- `fetch-remote` also accepts `application/octet-stream` (and an empty type) from the old hosts, because Google Drive and OneDrive often send it; the first bytes must still be JPEG, PNG, GIF or WebP.
- Restoring a nightly backup is an operator RPC (`TreeDO.restoreBackup`) with no route or script. The op log is not in the backup.
- Only Gregorian and Hindu calendars work. Other calendar ids throw `CalendarNotAvailableError`.
- `@ft/sync` has only in-memory storage. There is no browser or mobile persistence adapter yet.
- The `i18n` package has not been started. UI strings come with the web app.
- A display-name change reaches each tree once. A tree that is unreachable at that moment keeps the old name.
- Sockets stay open up to a day after logout if `closeSessions` failed or the D1 mirror had not yet listed the tree.
- The sync client drops ops rejected 'clock-skew', so a device more than 10 minutes fast loses offline edits and stays ahead.
- The server samples the projection shadow check at 1%. A missed divergence is never repaired, because no snapshot is forced.
- Family term overrides are keyed by path, so an override for `H.M` also applies to a fiancé's mother.
- A new invitation does not change an existing member's role (Members, in the Tree menu, does). Deleting a tree is final: its nightly backups go with it, and there is no grace period.
- "Message the admin" is read in the app only (Review tab); no email is sent, because no email provider is configured. There is no site-wide admin role or screen.
- What a user calls one person (`TermOverride.personId`) is one word in every language, visible to its author only. Google Drive album previews need the folder shared with "Anyone with the link"; the page cannot tell when Google shows nothing.
- India kinship terms are drafts awaiting native-speaker review (16 open questions in `packs/india/REVIEW.md`).
- CI runs twice for pull requests from branches in the same repository (push and pull_request).

## Open product decisions

- **Released claims:** an admin with no claim can claim and self-approve a node released by `member.remove`, then see the former claimant's self-only data. Erase it on release, or refuse self-approval?
- **`person.unmerge` from clients:** it carries claims, members and restore records verbatim for admins and owners. Restrict it like `governance.restore`, given that editor unmerges are allowed with checks?
- **Editor privacy changes:** editors can loosen privacy or add guardians on an unclaimed adult, revealing data that §6.6 shows only to admins and the person. Should they be able to?
- **Clock-skew recovery:** should the sync client re-stamp and resend rejected ops, and correct its stored HLC?
- **Projection drift:** add a state hash or periodic re-snapshots to catch sampled-out divergences?
- **Free-tier numbers, phone/WhatsApp OTP, reference location per tree or branch, brand and domain, term reviewers, company and payments setup:** still open (plan §13).

## Next phases

1. **Phase 3, web MVP (`apps/web`).** A React and Vite SPA served as Worker static assets.
   Built: sign-in (email code, on-screen test codes for an allowlist, Google), trees, tree
   views from `@ft/layout`, "start with yourself" onboarding, person editing and adding
   relatives, kinship lookup in mr/hi/en-IN, people search, invites (a used-up link leads to the tree or the home page; copy, WhatsApp, share
   sheet) and joining, the review queue, undo of your own edits, IndexedDB storage for
   `@ft/sync`, import of a family file into a new tree (the old site's spreadsheet, GEDCOM
   or a backup from this app, parsed in the browser in a lazily loaded chunk), and Playwright smoke
   and import tests; photos (add from the camera or files, resized on the device, thumbnails,
   profile photos as avatars on cards, in the panel and the People list, a full-screen viewer
   with captions, download, delete and undo, who can see each photo), "Add photos from the
   old site or a backup", notes with clickable links and "Family notes & albums", and "Tidy up" (Tree menu, and
   offered after an import; owners, admins and editors): a to-do list computed from the tree as
   it is now, in five sections, one item at a time or as a list, each change an ordinary op with
   Undo: male or female (context: parents, spouses, children; a spouse of known sex is only a
   hint, nothing is guessed from names), names (bracketed parts, a one-word nickname that may be
   a surname, a middle name of several words, an "other name" with a different surname: an
   editable split into birth and married names), marriages still "current" (current, divorced,
   separated or ended by death), living or deceased (oldest generations first; deceased with an
   optional death year as a death event), and "Lives in" (a person note that is only a town
   becomes a residence event at a reused or new place, the note deleted, in one batch). Skips are
   remembered on the device only. The person panel now shows other names and "Lives in". Brothers and sisters stand eldest first
   (sibling ranks, which the old site's import takes from the sheet's order; Tree menu: "Brothers and
   sisters in the imported order" for a tree imported earlier). A couple married within the family is
   drawn in both branches, one of the two greyed (`repeatFamilies` in `@ft/layout`): both cards show
   the same record. Names in Latin letters are in handwriting (Patrick Hand), and Google Drive and
   Google Photos links in the family notes are listed below the tree. The owner and admins
   save a backup with every photo (`docs/backup-format.md`), and an import of that file brings the
   photos back; the tree can also be saved as a spreadsheet, whose empty template a new family
   downloads, fills in and imports; editors add, edit and remove family notes and links; a woman's name before
   marriage has its own fields; "See the tree as someone else" shows admins another person's
   view, read-only (`domain/viewAs.ts`). The whole site switches to Marathi in Devanagari and back
   (`src/locales`, loaded when chosen, kept per device), with names typed in Latin letters written in
   Devanagari (`packages/names/src/deva-names.ts`: a list of common names, then rules); the Marathi
   still needs a native speaker's reading. Still to do: history view, privacy centre, reminders settings, and Hindi UI strings.
   Before the pilot it also needs an email provider, the domain, reminder emails, moving
   the family over (an import of the old site's spreadsheet), and the legal review from
   plan §11.
2. **Phase 4, plans and billing.** Razorpay (UPI AutoPay) and Stripe checkout, webhooks into
   `subscriptions`, the TreeDO plan snapshot refreshed over RPC, plan limits enforced, and
   the plan UI.
3. **Phase 5, mobile (`apps/mobile`).** An Expo app reusing the shared packages, an
   expo-sqlite storage adapter, offline sync, push notifications, non-personalized ads with
   UMP consent, RevenueCat, and store listings.
