# Implementation plan: multi-family tree service with culture packs

Status: Phases 0-2 are built (see `docs/status.md`). This plan was updated on 21 December 2026 where a decision changed during the build; those places say so.
Inputs: `reports/Family tree app market India.md`, `reports/Global family tree culture markets.md`

## 1. Summary

We will build a private, collaborative family-tree service. Anyone can create a tree, invite relatives with a link, let each relative claim their own node, and contribute. It runs on Cloudflare: web first, Android/iOS later. The core is **culture-neutral**. Regional behaviour lives in **culture packs**, which are versioned data files containing kinship terms, extra fields, naming rules, calendars, reminders and privacy defaults. **India is the first pack**, with Marathi, Hindi and Indian English variants. The second pack (Urdu/Bengali) is the test that the core really is neutral.

The guiding rule from the research is **store facts, compute labels**. The core stores neutral facts: parent links, birth order, sex, link types, a date's original calendar, and typed name parts. Packs turn those facts into terms, fields and reminders. Some facts, such as birth order and a date's original calendar, cannot be recovered later. So the data model is the one part we must get right before the first real tree is stored.

## 2. Key decisions

### 2.1 Start fresh, in this repo

We will build new code in this repository as a monorepo, and move the current single-family app to `legacy/family-site/`, where it keeps running until the family migrates. Very little of the current code carries over:

| Current app | Why it doesn't carry over |
|---|---|
| One `parent_id` per person, plus a separate spouses table | Can't represent two parents, multiple marriages or cousin marriage without duplicate records (e.g. the `Lochan`/`Lochan2` workaround) |
| One family per database, a shared admin password, base64 cookie | No users, no tenancy, no real authentication |
| `@cloudflare/next-on-pages` | Deprecated; we'd have to migrate anyway |
| `react-d3-tree` | Draws strict trees only; can't show couples, two parent lines or pedigree collapse |
| Public `r2.dev` image URLs | Private trees need signed, time-limited media URLs |

What we keep is knowledge and data: the Excel format (as an importer), the family's data (migrated with a script), the R2 bucket, and the lessons from the admin and submission flows. The tag `v1-family-site` marks the old app. It exists locally but still has to be created on GitHub.

### 2.2 Stack

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript everywhere | Domain logic is shared by Worker, browser and React Native |
| Monorepo | pnpm workspaces | Changed: no Turborepo. `pnpm -r typecheck` and `pnpm -r --workspace-concurrency=1 test` were fast enough |
| API | Cloudflare Worker + **Hono** | One Worker for API, Durable Objects and cron. Hono carries the middleware, health check, invite landing pages and media file route; REST handlers go through a small router driven by the `ROUTES` table in `api-contract`, which parses requests and checks responses against the contract |
| Per-tree data | **One Durable Object per tree, with SQLite storage** | Isolation per family, strong consistency, WebSockets for live editing, easy per-tree export and delete |
| Accounts, billing, directory | **D1** (central) | Users, sessions, tree directory, memberships, invites, subscriptions, consents |
| Media | **R2** (private) + Cloudflare Images | Signed URLs; quotas per tree |
| Background jobs | Cron Triggers + Durable Object alarms | Built: an hourly cron sweeps D1, and each TreeDO has a daily alarm (backup, history pruning, media purge, session checks). Queues are not used yet; they come with reminder fan-out, email and large imports |
| Web app | React + Vite SPA, served as Worker static assets | The Worker server-renders invite landing pages so WhatsApp link previews work. This avoids running Next.js on Workers. |
| Mobile (later) | Expo / React Native + expo-sqlite | Reuses `core`, `kinship`, `dates`, `packs`, `sync` |
| Validation | zod | Shared schemas in `api-contract` |
| Auth | Built-in email one-time-code sign-in (D1) | Changed from Better Auth: a 6-digit code stored only as an HMAC, sessions in D1 (30 days sliding, 90 days absolute), cookie for browsers and bearer token for native clients. No email provider is wired yet. Google and Apple sign-in are not built. Phone/WhatsApp OTP is a later option for India (it has per-message costs) |
| Payments | Razorpay (INR, UPI AutoPay) and Stripe (international) on the web; store purchases via RevenueCat in the apps | The single payer can upgrade on the web, avoiding most store fees |
| Astronomy (for tithi) | `astronomy-engine` (MIT) | Sun/moon longitudes and sunrise |
| Indic transliteration | `@indic-transliteration/sanscript` or equivalent | Cross-script name search |
| Tests | Vitest, `@cloudflare/vitest-plugin`, fast-check, Playwright | Changed: the server's tests run in workerd through `@cloudflare/vitest-plugin` with Vitest 4 (packages use Vitest 3). Playwright arrives with the web app |

## 3. Architecture

```
            ┌──────────────── apps/web (SPA) ───────────────┐   ┌──── apps/mobile (later) ────┐
            │ UI · views · sync client (IndexedDB/OPFS)      │   │ UI · sync client (SQLite)   │
            └───────────────┬───────────────────────────────┘   └──────────────┬──────────────┘
                            │ HTTPS (REST) + WebSocket (tree sync)               │
┌───────────────────────────▼────────────────────────────────────────────────────▼───────────┐
│ apps/server — one Cloudflare Worker                                                         │
│  Hono router: /auth /trees /invites /media /billing /public  ·  invite landing pages (SSR)  │
│  ├─ TreeDO (Durable Object, SQLite)  one per tree: data · op log · members · WebSockets     │
│  ├─ D1 "accounts": users · sessions · tree directory · invites · subscriptions · consents   │
│  ├─ R2 "media": photos/documents (private, signed URLs)                                     │
│  ├─ Cron: hourly D1 sweep (later: reminder scan)   Queues (later): import/export · email    │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
Shared packages (pure TS, no platform deps): core · dates · kinship · names · packs · layout ·
tree-engine · sync · api-contract · import-export · i18n (not started)
```

**Request path for tree data.** The client opens a WebSocket to `/trees/:id/sync`. The Worker checks the session, looks up membership in D1, and forwards the connection to that tree's TreeDO. The TreeDO is the only writer for its tree. It validates every operation against permissions and invariants, appends it to the op log, and sends each connected client **only what that viewer is allowed to see** (see §6.6). The validation, op log rules, projection and sync protocol live in the platform-free `tree-engine` package (§5.12); the TreeDO hosts it on SQLite storage and WebSockets.

## 4. Repository layout

```
apps/
  server/            Worker: API, TreeDO, cron, queue consumers, static assets
  web/               React SPA (Phase 3, not started)
  mobile/            Expo app (Phase 5, not started)
packages/
  core/              domain model, invariants, operations, graph queries, privacy rules
  dates/             calendar-aware date type, calendar engines, recurrence
  kinship/           relationship-path computation + term rule engine
  names/             typed name model, formatting, parsing, transliteration
  packs/             pack schema + loader; packs live in packs/<id>/
  layout/            tree layout algorithms (pure positions, renderer-agnostic)
  tree-engine/       authoritative engine for one tree: authorization, op log, projection, sync protocol
  sync/              client sync engine: local store adapter, op queue, socket
  api-contract/      zod schemas for REST + WebSocket messages
  import-export/     GEDCOM 7 / 5.5.1, legacy Excel, JSON backup
  i18n/              UI strings (ICU MessageFormat), locale helpers, RTL support (not started)
packs/
  india/             base + mr + hi + en-IN (first pack)
legacy/
  family-site/       current app, unchanged, still deployable
docs/
reports/ research_notes/
```

## 5. Modules

Each module below lists its purpose, what it contains, and what the India pack adds.

### 5.1 `core`: domain model and rules
- **Entities:** Person, Name, Union, ParentLink, Tie (non-lineage), Event, Attribute, Media, Note.
- **Invariants:**
  - no one can be their own ancestor
  - a child has at most one birth mother and one birth father
  - every link points to an existing, non-deleted person
  - each union has two distinct partners
  - a person may be in several concurrent unions
- **Operations:** every change is a typed op. Each op carries an `opId`, the actor, a hybrid logical clock timestamp and a payload. An op applies purely, as `(state, op) → state | error`, and has an inverse for undo. As built, the op set is generic rather than one op per field: `entity.put / patch / delete / restore` for every entity kind, plus `siblings.reorder`, `person.merge / unmerge`, `member.put / patch / remove`, `claim.request / decide`, `suggestion.create / decide`, `settings.patch`, `batch`, and two that only hosts send (`entity.forget` for projections, `governance.restore` for stored inverses).
- **Authorization:** `authorize(state, actor, body, today, opts)` decides per op: apply, wrap as a suggestion (contributors), or deny. Decided during the build: authorship fields (`createdBy`, `authorUserId`, `uploadedBy`, a personal term override's user) must name the actor; editors cannot write records hidden from them ("blind writes"); editors cannot move records onto a minor they are not 'self' for (the person or their guardian); `governance.restore` is accepted only from the host's log.
- **Graph queries:** parents, children, siblings with relative age, spouses, ancestors and descendants up to a depth, all paths between two people (for pedigree collapse), and generation number from a founding ancestor.
- **Privacy evaluation:** `visibleFields(viewer, person) → FieldMask`. It is used by the server for enforcement and by clients for UI hints.
- No platform dependencies, so it runs in the Worker, browser and React Native.

### 5.2 `dates`: dates that remember their calendar
- `FamilyDate = { calendar, precision, parts, original?, approxGregorian }`
  - `calendar`: `gregorian | hindu-amanta | hindu-purnimanta | hijri | hebrew | east-asian-lunar | …`
  - `precision`: `day | month | year | about | before | after | between`
  - `parts`: calendar-specific. For Hindu dates: `{ masa, adhik?, paksha, tithi, year?, samvat? }`; for lunar calendars: `{ leapMonth? }`.
  - `original`: the text the user typed
  - `approxGregorian`: used only for sorting
- **Engine interface:** `toGregorian(date, location)`, `fromGregorian(date, calendar, location)`, `nextOccurrence(rule, after, location)`.
- **Recurrence rules:**
  - yearly on the Gregorian date
  - yearly on a tithi
  - yearly on a lunar date
  - Nth anniversary
  - fixed observances (e.g. Pitru Paksha / Sarva Pitri Amavasya)
- **India engine (Phase 1):**
  - tithi from sun and moon longitudes (`astronomy-engine`), with Lahiri ayanamsa for solar months
  - amanta month naming (Marathi, Gujarati) and purnimanta month naming (most Hindi regions), chosen by the pack variant
  - adhik (leap) months, and tithis that are skipped (kshaya) or repeated
  - computed for the tree's **reference location**, default chosen by the family (e.g. Pune), because tithi at sunrise depends on place
  - shraddha uses the tithi prevailing in the afternoon (aparahna), set as a pack rule
- **Correctness:** tested against published panchang dates for festivals across 10+ years and several cities. Families can correct a computed date by hand, and the correction is stored as an override, not an edit to the fact.
- Gregorian and Hindu engines ship in Phase 1. Hijri, Hebrew and East Asian lunar engines plug into the same interface later; until then, using one throws `CalendarNotAvailableError`. The calendar ids are already in the type, so packs can name them.

### 5.3 `kinship`: "what do I call them?"
1. **Path:** find the shortest relationship path from viewer to person, preferring blood over marriage. With pedigree collapse there can be several paths; all are kept, and the pack picks the preferred one. The path is a list of steps, e.g. `F > eB > W` (father's elder brother's wife). Each step records sex, relative age (elder/younger/unknown, from sibling rank or birth dates) and link type (birth, adoptive, step …).
2. **Rules:** a pack has an ordered rule table. Each rule is a pattern over steps, with conditions on viewer sex, person sex, relative age, side and link type, and produces a term per language. The first match wins.
3. **Overrides:** family-level overrides apply first ("in our family Atya is called Akka"), then the published pack.
4. **Fallback:** a description built in the viewer's language ("father's elder brother's son"), so the engine always answers.
5. **Both directions:** what I call them and what they call me.
6. **Golden tests per pack:** fixture trees with expected terms, reviewed by native speakers.

### 5.4 `names`: typed, multi-script names
- **A name is an ordered list of parts:** `given | surname | father-name | husband-name | patronymic | nasab-chain | kunya | laqab | middle | nickname | day-name | praise-name | generation-char | honorific`.
- **Name records:** each person has several name records (`birth`, `married`, `alias`, `religious`), each in one or more scripts (`Latn`, `Deva`, `Gujr`, `Taml` …).
- **Display:** packs define display patterns and sort keys.
- **India example:** a common Marathi pattern is *Given + Father's given name + Surname* before marriage and *Given + Husband's given name + Surname* after. The middle part is **computed** from the links (not typed in twice), and the birth name is kept as a separate record. This replaces today's `alt_name` workaround.
- **Search:** transliteration lets a search for `Joshi` find `जोशी`, and vice versa. Each script form is stored and indexed.

### 5.5 `packs`: culture packs as data
A pack is a versioned, schema-validated JSON bundle:

As built (`packages/packs/src/schema.ts`; the India pack is `packs/india/src/pack.json`):

```jsonc
{
  "id": "india", "version": "1.0.0", "name": {...}, "defaultVariant": "mr",
  "variants": [
    { "id": "mr", "locale": "mr-IN", "calendar": "hindu-amanta", "script": "Deva", "direction": "ltr", ... },
    { "id": "hi", "locale": "hi-IN", "calendar": "hindu-purnimanta", "script": "Deva", "direction": "ltr", ... },
    { "id": "en-IN", "locale": "en-IN", "calendar": "hindu-amanta", "script": "Latn", "direction": "ltr", ... }
  ],
  "kinship": { /* ordered rules: path pattern → term per variant, review status; fallback words */ },
  "fields": [ /* gotra, kuldevi/kuldevata, native place, … with sensitivity + inheritance rules */ ],
  "names": { /* parts, display patterns, computed parts */ },
  "calendars": ["gregorian", "hindu-amanta", "hindu-purnimanta"],
  "reminders": [ /* shraddha by tithi, Pitru Paksha, birthdays */ ],
  "privacyDefaults": { "livingAdult": {...}, "minor": {...}, "deceased": {...} },
  "linkKinds": ["birth", "adoptive", "step", "foster", "dattak"], "tieKinds": ["sworn", "guardian", "godparent", "other"]
}
```

- **Calendars (changed):** each variant names its month system as a `calendar` id (amanta or purnimanta) instead of a `monthSystem` flag, and the pack's `calendars` list must declare every calendar a variant or reminder uses; `checkPack` enforces this.

- **Selection:** packs are chosen per family (default) and per viewer (language/variant). A mixed-culture tree can enable several packs.
- **Fields:** each pack field declares a `sensitivity` (`normal | special`) and an `inherit` rule (`patrilineal | matrilineal | none`). Fields marked `special` go through the consent and region rules in §8.
- **Updates:** packs ship with the app and can also be fetched by version, so a corrected term reaches everyone without an app release.

### 5.6 `layout`: drawing a graph that isn't a tree
- **Views:**
  - descendants of a person
  - ancestors of a person (pedigree)
  - hourglass (both, centred on a person)
  - "my family" (relatives within N steps)
- **Couples:** shown as one unit, with children hanging from the union. Multiple unions are shown side by side. A person reached by two paths is drawn once, with a "same person" connector.
- **Output:** plain positions and edges, rendered as SVG on the web and react-native-svg/Skia on mobile.
- **Scale:** virtualized rendering and collapsible branches, targeting 5,000 people per tree.

### 5.7 `sync`: local-first client
- **Local store:** an adapter interface. The web uses IndexedDB or OPFS SQLite; mobile uses expo-sqlite.
- **Write path:** the client writes ops locally (optimistic), queues them and sends them over the socket. The server acknowledges each op with a sequence number, or rejects it with a reason.
- **Conflicts:** the server's order wins, last writer per field. Structural deletes are soft and reversible. The client replays its pending ops on top of the server state.
- **Reconnect:** the client sends `lastSeq` and receives the missing ops, or a fresh snapshot if too far behind. Snapshots and ops are already filtered for this viewer (§6.6).
- **Testing:** property-tested with fast-check. Random concurrent op sequences must converge to the same state on every client.

### 5.8 `import-export`
- **Legacy Excel** (current `data.xlsx` format) → new model, including the migration rules in §10.
- **GEDCOM:** import of 7.0 and 5.5.1; export of 7.0, with extensions for our types (tithi dates, ties, multi-script names) that degrade gracefully in other tools.
- **JSON backup:** full and lossless, used for "download my tree" and account deletion.
- **Processing:** planned to run in Queues for large files. As built, imports run in process: the legacy migration is a command-line tool (`src/cli/migrate-legacy.ts`) that writes a JSON backup and a review report, and the server's export route uses only the parts that do not need exceljs (`@ft/import-export/portable`).

### 5.9 `apps/server` areas
- **auth:** sign-up and sign-in with an email one-time code, sessions (logout, logout everywhere), profile (`POST /me`), account deletion. Linked identities (Google, Apple) are not built.
- **trees:** create, settings (packs, reference location, privacy defaults), transfer ownership, delete.
- **TreeDO:** storage schema (§6), op handling, permission checks, per-viewer projection, WebSocket hub, suggestion queue, history, search index (SQLite FTS5).
- **invites and claims:** see flows in §7.
- **media:** signed upload URLs, image variants, quota accounting, signed read URLs.
- **notifications:** activity feed (from the op log), daily or weekly email digests, push later.
- **reminders:** a daily cron enqueues trees. Each TreeDO computes upcoming events with `dates` plus pack reminder rules and sends email (push later).
- **billing:** checkout sessions (Razorpay/Stripe), webhooks, entitlement per tree, limits enforced in the TreeDO.
- **public:** invite landing pages with Open Graph tags, a removal-request form for non-members, and the free kinship finder.
- **admin:** our own support tools (abuse reports, removal requests, refunds). This is separate from tree admins.

### 5.10 `apps/web` (not started)
- Onboarding, then create a tree, then a "start with yourself, parents and grandparents" wizard.
- Tree views (from `layout`), person profile, editing panels, search.
- Invite sheet with a WhatsApp/share button. Claim flow on the invite landing page.
- Review queue for contributors' suggestions. History with undo.
- "What do I call them?" lookup on every profile.
- Reminders settings.
- Privacy centre: per-person and per-field visibility, special-field consent.
- Import/export. Plans and billing for tree owners.
- Responsive and phone-first. Hindi and Marathi UI strings from Phase 3.

### 5.11 `apps/mobile` (Phase 5, not started)
- Expo app reusing the shared packages; local SQLite and offline editing.
- Push notifications for reminders and activity.
- Ads: non-personalized only, Google UMP consent in the EEA/UK, never on minors' profiles or for users who are minors or of unknown age.
- Store purchases via RevenueCat alongside web checkout.

### 5.12 `tree-engine` (added during the build)
- The authoritative engine for one tree, with no platform dependencies: it applies and authorizes ops (through `core`), keeps the op log and outcomes, turns contributor ops into suggestions, runs undo from stored inverses, projects every op and snapshot per viewer, and speaks the sync protocol from `api-contract`.
- Storage is a port (`TreeStorePort`); `MemoryTreeStore` is the in-memory version used by tests and by `@ft/sync`'s reference server. The TreeDO implements it on SQLite.
- Abuse limits: ops stamped too far ahead of the server clock are refused (`clock-skew`), per-connection op and rejection budgets (`rate-limited`), a cap on stored rejections per member, and history pruning with a floor (plan history limits).
- A shadow check re-projects the state and compares it with the projected op; it runs on a sample of ops (`verifyProjection`), because a full projection of a 5,000-person tree costs about 57 ms.

## 6. Data model

### 6.1 TreeDO (SQLite, one database per tree)

The first draft listed one table per entity. Changed during the build: the entities are typed records defined in `core` (`packages/core/src/model.ts`) and validated by `api-contract`, and the TreeDO stores each one as JSON. The storage (`apps/server/src/tree/store.ts`) is:

```sql
meta(id = 1, tree_id, seq, head_day, settings, plan, created_at, next_daily_at, status, history_floor)
records(kind, id, json)                  -- person, name, union, parentLink, tie, event, attribute, place,
                                         -- media, note, termOverride, member, claim, suggestion
commits(seq PRIMARY KEY, op_id UNIQUE, actor, source, parts, json)   -- op log entry with its inverse
commit_parts(seq, part, json)            -- large commits split into parts
outcomes(op_id, json, actor, rejected, at)                           -- acks and rejections, per op
outbox(id, kind, payload, attempts, next_attempt_at)                 -- D1 membership mirror, retried
member_removals(user_id, removed_at)
departed_users(user_id, departed_at)
```

Search (SQLite FTS5) is not built; `names` has an in-memory search index for clients.

Notes:
- **Relative age** comes from the parent link's `siblingRank` when set, otherwise from birth dates, otherwise "unknown". The UI asks about sibling order when siblings are added, because so many kinship terms depend on it.
- **Mothers:** every child links to its own birth mother and birth father. Concurrent unions are just several union records sharing a partner.
- **Pedigree collapse:** a person exists once and is reachable by several paths. A merge tool (`person.merge`) fixes duplicates, and the op log records the merge so it can be undone.
- **Inherited fields** like gotra are computed at read time, down the line the pack specifies. They are stored only when a person overrides them. Women keep their birth clan by default; packs can show a married-clan view if wanted.

### 6.2 D1 `accounts`

As built (`apps/server/migrations/`). Changed: no `identity` table (email is the only sign-in method so far), no `birth_year` or tree `region` yet, sessions are our own, and sign-in codes, rate limits and an audit log have tables.

```sql
users(id, email, display_name, locale, country, created_at, deleted_at)
email_codes(email, code_hash, expires_at, attempts, created_at)        -- one live sign-in code per address
sessions(id, user_id, created_at, expires_at, last_seen_at, user_agent)
trees(id, name, owner_user_id, plan /* free|family */, status, created_at, deleted_at, mirror_seq)
memberships(tree_id, user_id, role, person_id, updated_seq, removed_at) -- mirror of the TreeDO's members
invites(code_hash, id, tree_id, person_id NULL, role, created_by, expires_at, max_uses, uses,
        auto_approve, created_at, revoked_at)                          -- only a hash of the code is stored
subscriptions(id, tree_id, payer_user_id, provider /* razorpay|stripe */, provider_ref, status, period_end, …)
consents(id, user_id, purpose, version, granted, tree_id, at)          -- ads, special fields, terms, marketing
removal_requests(id, tree_hint, tree_id, person_description, requester_name, requester_contact,
                 reason, status, created_at, due_at, updated_at)
rate_limits(key, window_start, count)
audit_log(id, at, actor_user_id, tree_id, action, detail_json, dedupe_key)
```

### 6.3 Roles and permissions

| Action | Owner | Admin | Editor | Contributor | Viewer | Claimed person (self) |
|---|---|---|---|---|---|---|
| View tree (subject to privacy) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Edit own profile | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (always) |
| Add/edit others | ✓ | ✓ | ✓ | suggestion → review | — | — |
| Change structure (links, merges, deletes) | ✓ | ✓ | ✓ | suggestion → review | — | — |
| Invite, approve claims, manage roles | ✓ | ✓ | — | — | — | — |
| Plan, billing, delete tree, transfer ownership | ✓ | — | — | — | — | — |

A claimed person always controls their own visibility and can ask for their node to be removed. Children are profiles managed by a parent or guardian in the tree, never accounts.

Rules settled during the build (enforced in `core`'s `authorize`):
- A record's author fields must name the member who sends it; nobody can write a record or suggestion in someone else's name, and a personal term override belongs to its author only.
- Editors cannot write, delete or restore records that are hidden from them, except when the server replays the stored inverse of their own op (undo).
- Editors cannot move a name, event, attribute or note onto a minor they are not 'self' for (the person or their guardian), and cannot restore a deleted minor without the birth event that makes them one.
- `member.remove` releases the member's approved claims, and its inverse restores them exactly.
- Every claim refusal gives the same answer (`CLAIM_UNAVAILABLE`), so a claim cannot be used to probe who exists.

### 6.4 Free and paid limits (initial numbers, to be tuned)
- **Free:**
  - unlimited people
  - unlimited viewers and claimed profiles
  - up to **10 members who can edit others**
  - 500 MB media
  - 30 days of history/undo
  - ads in the mobile app
- **Family plan** (one payer upgrades the whole tree):
  - unlimited editors
  - 20 GB media
  - full history
  - no ads
  - poster/PDF exports
  - priority support
- **Never limited:** claiming your own node and editing your own profile, because the invite loop is the growth engine.

### 6.5 Plan enforcement
The TreeDO keeps a snapshot of the plan's limits in `settings`. It refreshes it from D1 when a subscription webhook arrives (pushed through a DO RPC) and on a daily check.

### 6.6 Privacy enforcement and per-viewer projection
Because trees sync to devices, **the server never sends data a viewer may not see**. For each WebSocket connection the TreeDO computes the viewer's field mask and filters snapshots and ops before sending. Defaults:
- Living people's contact details and special fields are visible to admins and the person themselves only.
- Minors' profiles show name and relationships only, to members.
- A person can hide their photos, e.g. show a silhouette to everyone except chosen relatives.
- Non-members see nothing except the invite landing page, which shows the inviter's name, the tree name and the person being invited.

As built, `core`'s `projectState` and `projectOp` do the filtering and `tree-engine` applies them to every snapshot, op, ack and rejection. Records that leave a viewer's view are sent as `entity.forget`. Property tests check that no message carries a value the viewer's projection never held.

## 7. Key flows

1. **Create a tree:** sign up → name the tree → choose packs and variant (defaults from locale, e.g. `india/mr`) → add self, parents, grandparents (wizard asks sibling order) → invite.
2. **Invite and claim:**
   - An admin picks a person node and taps "Invite". An invite code tied to that node is created, and the share sheet opens with a pre-filled WhatsApp message.
   - The relative opens the link in a browser, with no app needed. The landing page shows who invited them and "Is this you?". They sign in with an email code (Google sign-in is not built yet).
   - A claim request goes to the inviter or admins. Invites tied to a node can be set to auto-approve.
   - On approval the relative becomes a member with their own node, sees the tree in their language, and gets a notice explaining what data about them exists and how to change or remove it.
3. **Edit and sync:** a local op is applied optimistically and sent to the TreeDO, which validates and appends it. Other clients receive it live. Contributors' ops become suggestions; when an admin approves, they are applied as one batch.
4. **History and undo:** the history view groups ops by actor and time. Undo applies the inverse ops, and is itself an op. As built, the server stores each op's inverse and runs undo itself; history older than the plan allows (30 days on the free plan) is pruned daily, and an op below the pruned floor can no longer be undone.
5. **Reminders:** a daily cron enqueues each tree. The TreeDO computes upcoming birthdays, anniversaries, shraddha tithis and Pitru Paksha for the next 14 days, and members get emails based on their reminder settings.
6. **Removal request by a non-member:** a public form identifies the tree via the invite link or our support team. Tree admins are notified and must act within a deadline; if they don't, our support handles it. Every step is logged.
7. **Upgrade:** the owner opens Plans and pays by web checkout (Razorpay with UPI AutoPay in India, Stripe elsewhere). A webhook updates `subscription`, the TreeDO limits refresh, and members see "this tree is on the family plan, thanks to X".
8. **Account deletion:** if the user owns trees, they must transfer or delete them first. Their authored content stays in the tree attributed to "former member". Their claimed node reverts to unclaimed, and their personal data is deleted. Stores require this to be available in-app and on the web. As built, deletion also erases the self-only data on nodes the user claimed, including claims already released by `member.remove`.

## 8. India pack (first pack)

**Variants:** `mr` (Marathi, amanta months), `hi` (Hindi, purnimanta months) and `en-IN` (Indian English terms such as "cousin brother" and "co-brother"). Gujarati, Tamil and Bengali follow once the system has been proven.

**Kinship rules: starter examples.** All terms must be reviewed by native speakers before launch, and families can override them.

| Path | Hindi (`hi`) | Marathi (`mr`) | Indian English |
|---|---|---|---|
| F.F / F.M | dada / dadi | ajoba / aaji | paternal grandfather / grandmother |
| M.F / M.M | nana / nani | ajoba / aaji (maternal) | maternal grandfather / grandmother |
| F.eB / F.yB | tau / chacha | kaka (variant-specific) | uncle (father's elder/younger brother) |
| F.eB.W / F.yB.W | tai / chachi | kaku | aunt |
| F.Z / F.Z.H | bua / phupha | atya / (review) | aunt / uncle |
| M.B / M.B.W | mama / mami | mama / mami | uncle / aunt |
| M.Z / M.Z.H | mausi / mausa | mavshi / (review) | aunt / uncle |
| eB / eZ | bhaiya / didi | dada / tai | elder brother / sister |
| eB.W | bhabhi | vahini | sister-in-law |
| Z.H | jija | (review) | brother-in-law |
| H.yB / H.eB (ego female) | devar / jeth | dir / (review) | brother-in-law |

Rows marked "(review)" are terms we are not confident about yet. The engine needs relative age at the uncle step (tau/chacha) and the viewer's sex for some in-law terms.

**Fields:**
- gotra (`special`, inherited down the father's line, women keep their birth gotra by default)
- kuldevi/kuldevata (`special`, inherited)
- native place / gaon (normal, inherited)
- community/caste: **not shipped as a field**. It is special-category data under GDPR-style laws and a social risk; families can use private notes if they insist.
- contact details (visible to admins and self by default)

**Names:** `mr` display pattern *Given + Father's/Husband's given name + Surname*, computed from links. The birth surname is a separate record. Names are kept in Devanagari and Latin script with transliteration search.

**Calendars and reminders:**
- birthdays by Gregorian date or by tithi (the person's choice)
- death anniversary (shraddha) by tithi, using the afternoon rule
- Pitru Paksha with Sarva Pitri Amavasya
- wedding anniversaries
- all reminders are opt-in per member

**Privacy defaults:** living people visible to members only; contact details visible to admins and self; minors limited to name and relationships.

## 9. Phases and exit criteria

Sizes are relative (S/M/L/XL) and to be refined once Phase 0 is done.

Status on 21 December 2026: Phases 0, 1 and 2 are built and tested, with the gaps listed in `docs/status.md` (no email or payment provider, no reminder emails, no public kinship finder, family data not yet loaded into a tree). Phase 3 is next.

| Phase | Scope | Exit criteria | Size |
|---|---|---|---|
| **0. Foundations** | Monorepo, CI (lint, typecheck, test), Wrangler environments (dev/staging/prod), move current app to `legacy/` and update its Cloudflare Pages root directory, fix the unauthenticated `download-data` route in legacy | Legacy site still deploys; CI green on an empty skeleton | S |
| **1. Core domain + India pack** | `core`, `dates` (Gregorian + Hindu), `kinship`, `names`, `packs` + `packs/india`, `import-export` (legacy Excel → new model) | Existing family imported with **no data loss** (Lochan duplicate merged, spouses deduplicated); kinship golden tests pass; family reviews 50 sample terms; tithi tests match published panchang | L |
| **1b. Public kinship finder** | Free "What do I call them?" page (Hindi, Marathi first), built on `kinship` | Live; tracks usage by language as an early demand signal | S |
| **2. Server** | D1 accounts, auth, TreeDO storage + op log + sync protocol, permissions + per-viewer projection, invites/claims, media, audit | API and integration tests: two users edit live; invite → claim → edit works end to end; a viewer never receives a hidden field (tested) | XL |
| **3. Web MVP** | Onboarding, tree views, profiles, editing, invite sheet (WhatsApp), claim landing, review queue, history/undo, search, kinship lookup, email reminders, Excel/GEDCOM import, export, privacy centre, hi/mr UI | Pilot: own family + 5–10 other families. Measure **claim rate**, contributors per tree, and new trees started by invitees (the research's first validation step) | XL |
| **4. Plans and billing** | Limits enforcement, Razorpay + Stripe web checkout, webhooks, entitlement, plan UI | First paying trees; measure paying trees ÷ active trees | M |
| **5. Mobile apps** | Expo app, offline sync, push, ads (non-personalized + UMP), RevenueCat, store listings | Published on Play Store and App Store; offline edits converge | XL |
| **6. Second pack: Urdu + Bangladeshi Bengali** | RTL layout, Perso-Arabic script, Hijri engine, Muslim-family UI (concurrent spouses, kafala, milk kinship, photo privacy) | The pack ships **without core schema changes**, proving the core is culture-neutral | L |
| **Cross-cutting: compliance** | See §11; India DPDP duties apply from **13 May 2027** | All DPDP items live before that date | — |

Phases 1 and 1b can overlap with Phase 2 once the `core` types are stable. The legacy family site stays live until the family has moved over in Phase 3. After that, its URL redirects to the new tree.

## 10. Migrating the existing family

A one-off script in `import-export` reads the current D1 export or Excel file and:
1. Maps `people` → `person` + `name` (`full_name` split into parts; `alt_name` → a `birth` name record).
2. Maps `parent_id` → `parent_link(kind=birth)`. It drops `Generation_N` placeholder nodes, because generation numbers are now computed.
3. Maps `spouses` → `union_`. A spouse whose `id` matches an existing person (e.g. married cousins already in the tree) is linked, not duplicated.
4. Detects duplicate children entered under each parent (same name, the parents married to each other, e.g. `Lochan` / `Lochan2`). It **merges** them into one person with two parent links, keeping the photo and the richer record.
5. Moves `tooltip` contents into notes, and detected emails/phones into private contact fields.
6. Maps `links` → notes or media links, and `galleries` → an album note.
7. Produces a report of every judgement call for the family to review before cutover.

## 11. Compliance and security checklist

Each item is built in during the phase shown, not added at the end.

| Item | Phase |
|---|---|
| Real authentication; signed, HttpOnly sessions; CSRF protection; rate limiting on auth and invites | 2 |
| Per-viewer projection; field-level privacy; living-private defaults | 2 |
| Minors as guardian-managed profiles; no accounts for under-18s in India until the parental-consent flow exists | 2–3 |
| Notice to people who claim their node; correct/remove-me flow for members and non-members | 3 |
| Special-category fields (gotra, kuldevi, religion) opt-in with consent records; never used for ads | 3 |
| Data export (JSON/GEDCOM) and account deletion on web and in-app | 3 / 5 |
| Signed, time-limited media URLs; per-tree media isolation in R2 | 2 |
| Backups: Durable Object point-in-time recovery plus nightly JSON export of each tree to R2 | 2 |
| Audit log of admin actions and removal requests | 2–3 |
| Region policy table (age thresholds, available fields, ad consent, notices) keyed by user country | 3, extended per pack |
| Ads: non-personalized only, UMP consent in EEA/UK/CH, none for minors or unknown ages | 5 |
| DPDP: breach-notification runbook, data processing records, consent-manager readiness, privacy notice | before 13 May 2027 |
| Legal review: platform liability for non-member relatives' data (one-hour opinion recommended by the research) | before Phase 3 pilot |

## 12. Testing strategy
- **Unit tests:** `core` invariants and ops; `names` formatting; `packs` schema validation.
- **Golden tests:**
  - kinship fixture trees per variant, reviewed by native speakers
  - calendar vectors (festival and tithi dates across years and cities)
- **Property tests:** sync convergence; undo restores state exactly; projection never leaks hidden fields.
- **Integration tests:** TreeDO and the API in workerd via `@cloudflare/vitest-plugin` (changed from `@cloudflare/vitest-pool-workers`).
- **End-to-end tests:** Playwright covering onboarding, invite → claim, edit, review and undo.
- **Migration test:** the real family export imports cleanly, and the review report is stable.

## 13. Open decisions
1. **Free-tier numbers:** 10 editors and 500 MB are placeholders. Set them after the pilot.
2. **Phone/WhatsApp OTP** sign-in for India: worth the per-message cost if email sign-in hurts claim rates?
3. **Reference location for tithi:** one per tree (simpler) or one per branch (more correct for families spread across regions)?
4. **Brand and domain** for the service, separate from the family site.
5. **Who reviews the Marathi and Hindi term tables:** family members first, then paid reviewers for other languages.
6. **Company and payments setup** (Razorpay/Stripe accounts, GST registration) needed before Phase 4.
7. **Decisions raised during the build** (released claims, `person.unmerge` from clients, clock-skew handling in the client, projection-check recovery, and others) are listed in `docs/status.md`.
