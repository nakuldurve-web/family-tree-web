# @ft/server

The family-tree service's backend: one Cloudflare Worker (Hono) that serves the REST API,
the tree sync WebSocket, invite landing pages, private media, sign-in (email codes, test
codes, Google) and the built web app (`apps/web/dist`, as Workers Static Assets). Each family tree lives in
its own Durable Object (`TreeDO`, SQLite storage). Accounts, the tree directory and invites
live in D1, and media in a private R2 bucket. The architecture is in
`docs/implementation-plan.md` (sections 3, 5.9, 6 and 7). The wire contract is
`@ft/api-contract`.

| Binding / variable | Kind | What it is |
|---|---|---|
| `TREE` | Durable Object namespace (`TreeDO`) | One object per tree: op log, members, sync sockets, daily alarm |
| `DB` | D1 database | Accounts, sessions, tree directory, memberships, invites, audit log (`migrations/`) |
| `MEDIA` | R2 bucket (private) | `trees/<treeId>/media/<mediaId>` uploads and nightly `backups/<treeId>/<yyyy-mm-dd>.json` |
| `APP_ORIGIN` | var | The web app's origin: the only CORS origin, also trusted by the CSRF check |
| `EMAIL_MODE` | var | Sign-in email delivery (`src/email.ts`): `log`/`test` work only on loopback hosts; `screen` is test sign-in (codes shown on the page to invited testers, no email; `src/auth/screen-codes.ts`); anything else is a provider, and none is implemented yet |
| `SESSION_SECRET` | secret (required) | At least 32 random characters. Keys the HMACs of sign-in codes, rate-limit keys, media tokens and the Google sign-in state cookie |
| `SCREEN_CODE_EMAILS` | secret (optional) | Test sign-in: the invited testers' addresses, separated by commas or spaces |
| `SCREEN_CODE_KEY` | secret (optional) | Test sign-in: the testers' shared key, at least 12 characters. Anyone with it can sign in as any listed address, so it is for private testing only |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secrets (optional) | "Sign in with Google" (`src/auth/google.ts`); off unless both are set |
| `REMOTE_MEDIA_TEST_ORIGINS` | local `--var` only | Browser tests of "Copy photos from the old site": loopback origins `fetch-remote` may also fetch from, honoured only on requests to a loopback host (`src/remote-media.ts` `testOrigins`). A config test keeps it out of every environment in `wrangler.jsonc` |

The optional secrets are never in `wrangler.jsonc` (so `wrangler deploy` does not demand
them); set them with `npx wrangler secret put <NAME> --env <env>` where wanted, or in
`.dev.vars` locally. `GET /auth/methods` tells the web app which sign-in methods work.

The `assets` block of `wrangler.jsonc` serves the web app from the same Worker, so app and
API share one origin. Requests to the server's paths (`assets.run_worker_first`: `/auth/*`,
`/me`, `/me/*`, `/trees`, `/trees/*`, `/invites/*`, `/invite/*`, `/media/*`, `/public/*`,
`/health`) run the Worker. Every other path is a static file from `apps/web/dist`, and unknown paths get
`index.html` (the app's router takes over). A new server path must be added to that list too;
`test/deploy-config.test.ts` fails otherwise. `pnpm run dev` and `check:bundle` create a
placeholder `apps/web/dist` when the app has not been built (`scripts/web-dist.mjs`), and
`deploy:*` refuse to run until it has been (`pnpm --filter @ft/web build`).

`src/env.ts` is the source of truth for these. `wrangler.jsonc` must declare exactly the
same names in every environment, and `test/deploy-config.test.ts` checks that.
`npx wrangler types <file>` generates matching declarations if you want to compare, but
do not commit its output (`worker-configuration.d.ts` is git-ignored).

## Local development

Prerequisites: Node 20+, pnpm (`pnpm install` at the repository root). No Cloudflare
account is needed: `wrangler dev` runs the Worker, D1, R2 and Durable Objects locally in
workerd and keeps their data under `apps/server/.wrangler/state`.

```sh
cd apps/server
cp .dev.vars.example .dev.vars              # then set SESSION_SECRET (git-ignored)
#   e.g. SESSION_SECRET=$(openssl rand -base64 48)
pnpm run db:migrate:local                   # = wrangler d1 migrations apply DB --local
pnpm run dev                                # wrangler dev on http://localhost:8787 (scripts/dev.mjs also passes
                                            # the optional .dev.vars settings, which wrangler would skip)
```

For the web app, run `pnpm --filter @ft/web dev` as well and open http://localhost:5173:
the Vite dev server proxies the server paths to `wrangler dev`, so the app and the API are
same-origin locally too. Test sign-in and Google sign-in work locally once their secrets
are in `.dev.vars` (for test sign-in also add `EMAIL_MODE=screen` there, which overrides the `log` default; Google's redirect URI is
`http://localhost:5173/auth/google/callback`, built from `APP_ORIGIN`).

The top level of `wrangler.jsonc` holds the local settings: `APP_ORIGIN` is
`http://localhost:5173` (the Vite dev server) and `EMAIL_MODE` is `log`. With `log`,
sign-in emails, including their codes, are printed to the `wrangler dev` console
(`[email:log] ...`). They are never sent anywhere. `log` and `test` refuse to run (503)
on any non-loopback host, so `wrangler dev --remote` and deployments never print codes.

A sign-in from the command line, with fictional data (native clients send
`X-Client: native` and get a bearer token instead of the cookie):

```sh
curl -s localhost:8787/health
curl -s -X POST localhost:8787/auth/email/start \
  -H 'Content-Type: application/json' -d '{"email":"demo@example.com"}'
# read the 6-digit code from the wrangler dev console, then:
curl -s -X POST localhost:8787/auth/email/verify \
  -H 'Content-Type: application/json' -H 'X-Client: native' \
  -d '{"email":"demo@example.com","code":"123456"}'          # -> {"user":...,"session":{"token":...}}
TOKEN=...                                                     # session.token from the reply
curl -s -X POST localhost:8787/trees -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Demo family","packs":["india"],"defaultVariant":"india/mr"}'
curl -s localhost:8787/me -H "Authorization: Bearer $TOKEN"
```

The sync WebSocket is `ws://localhost:8787/trees/<treeId>/sync`, with subprotocols
`ft.sync` and `ft.bearer.<token>` (or the session cookie plus an allowed Origin). Send a
`hello` frame first. `@ft/sync`'s `WebSocketTransport` does all of this.

Sessions last 30 days, are renewed while in use, and end 90 days after the sign-in
whatever the renewals. `POST /auth/logout` ends one session and `POST /auth/logout-all`
every session of the user; either closes the sync sockets those sessions opened, in every
tree (each socket's attachment holds its session id, never the token). Each tree's alarm
also closes sockets whose session expired or disappeared from D1. A new account is named
"New member" unless the first `auth/email/verify` sends a `displayName` (the name is never
taken from the email address); `POST /me` changes the display name and locale, and a new
name reaches the user's member record in each of their trees as a server op.

A Google sign-in also stores the address of the account's Google picture with the identity
(`user_identities.picture_url`, only ever on Google's photo host). `GET /me` says whether
there is one (`hasGooglePhoto`), and `GET /me/google-photo` (`src/auth/google-photo.ts`)
fetches it for its owner, uncached, 300 times an hour at most.

Browsers get the `__Host-ft_session` cookie (Secure, HttpOnly, SameSite=Lax).
`http://localhost:5173` and `http://localhost:8787` are the same site, so the web app can
call the API with `credentials: 'include'`. Current Chrome and Firefox accept Secure
cookies on `http://localhost`. If a browser drops the cookie locally, use another browser
or the bearer flow above.

Notes:
- Rate limits apply locally too (for example, 5 sign-in starts per hour per address). Use
  new addresses, or reset everything with `rm -rf .wrangler/state` and apply the
  migrations again.
- A new migration goes in `migrations/` as the next `NNNN_name.sql`; the numbers are
  checked to be consecutive. Apply it with `pnpm run db:migrate:local`. Migrations must be
  additive (old code keeps running against the new schema while a deploy rolls out, and
  `wrangler rollback` does not undo migrations).

## Tests and checks

```sh
npx vitest run           # all tests, inside workerd (@cloudflare/vitest-plugin); D1 migrations applied by test/setup.ts
npx tsc --noEmit -p .    # types
pnpm run check:bundle    # deployability, see below; add --startup to profile the startup phase
```

`check:bundle` runs `wrangler deploy --dry-run` for the top level and for every
environment, which also validates `wrangler.jsonc`. It then checks each bundle. The only
imports allowed are `cloudflare:*` (no Node built-ins). It may not contain exceljs, `eval`
or `new Function` (workerd forbids them), or sources from `legacy/`. astronomy-engine and
the culture packs must be bundled. The gzip size must stay under the 3 MiB Free plan
limit. On 2026-12-21 the bundle was 1013 KiB raw and 248 KiB gzip. Startup took about
55-75 ms of CPU when last profiled (2026-12-20, at 919 KiB), measured locally (the
platform limit is 1 s). Most of that is module evaluation and the India pack validating
itself on import. `test/runtime.test.ts` runs astronomy-engine, Intl time zones and the
pack loader inside workerd.

## Scheduled work

- **Worker cron** (`triggers.crons` in `wrangler.jsonc`, hourly; `src/scheduled.ts`): sweeps
  D1 of expired sessions (sliding or absolute lifetime), expired sign-in codes, rate-limit
  rows whose window has passed, and invites expired or revoked more than 30 days ago. Each
  table is swept in bounded batches; what is left waits for the next run. Each run with
  something to report writes a `cleanup.swept` audit row (counts only). Locally,
  `wrangler dev --test-scheduled` exposes `/__scheduled` to trigger it.
- **TreeDO alarm** (daily per tree, plus mirror retries): projection refresh, history
  pruning (the free plan keeps 30 days of history and undo, the family plan all of it;
  `PLAN_LIMITS.historyDays`), backup, media cleanup, the deleted-account check, and the
  check of every open socket's session.

Each TreeDO runs its engine with `ENGINE_LIMITS` (`src/tree/types.ts`): ops stamped more
than 10 minutes ahead of the server clock are refused `clock-skew`, each socket may send
600 ops and collect 60 new rejections a minute before it is closed (`rate-limited`, 4429),
stored rejections are capped at 1000 per member, and the projection shadow check runs on a
1% sample of projected ops.

## Environments

| Environment | How it is selected | Worker | D1 database | R2 bucket |
|---|---|---|---|---|
| local (dev) | top level of `wrangler.jsonc`; `wrangler dev`, tests | `family-tree-dev` (not deployed) | `family-tree-accounts-dev` (local only) | `family-tree-media-dev` (local only) |
| staging | `--env staging` | `family-tree` (URL `https://family-tree.<subdomain>.workers.dev`) | `family-tree-accounts-staging` | `family-tree-media-staging` |
| production | `--env production` | `family-tree-production` | `family-tree-accounts-production` | `family-tree-media-production` |

Each environment is a separate Worker with its own Durable Object namespace, database,
bucket and secret. Nothing is shared, and the config test fails if two environments name
the same database or bucket.

Wrangler environments do **not** inherit `vars`, `secrets`, `durable_objects`,
`d1_databases` or `r2_buckets`, so every environment repeats them in full. Wrangler only
warns when one is missing, but the Worker would then run without that binding, so
`test/deploy-config.test.ts` fails instead. `compatibility_date`, `triggers` (the cron), the Durable Object
`migrations`, `observability`, `upload_source_maps` and `assets` are inherited from the top level.
Always pass `--env` to `wrangler deploy`. The top level's placeholder database id is not
meant to be deployed.

## First-time setup of an environment (staging shown; repeat with `production`)

Staging can deploy automatically from GitHub on every push (`.github/workflows/deploy-staging.yml`
running `scripts/ci-deploy.mjs`, which creates the D1 database and R2 bucket and fills in the
database id and `APP_ORIGIN` itself); the secrets to add are listed in `docs/deploy-staging.md`.

For a first try with no domain and no email provider, follow `docs/deploy-staging.md`, a
step-by-step guide to the staging Worker on a free `*.workers.dev` URL with test sign-in
(and optionally Google sign-in). The steps below are the reference.

You need a Cloudflare account (the Workers Free plan is enough: SQLite-backed Durable
Objects, D1 and R2 are all available on it) and `npx wrangler login`. All commands run in
`apps/server`.

1. **D1 database.** Create it, then paste the printed `database_id` over the placeholder
   in `env.staging.d1_databases` in `wrangler.jsonc`:

   ```sh
   npx wrangler d1 create family-tree-accounts-staging --location apac   # location hint is optional
   ```

2. **Schema.** Apply the migrations to the remote database. Wrangler tracks applied
   migrations in the database's `d1_migrations` table:

   ```sh
   pnpm run db:migrate:staging    # = wrangler d1 migrations apply DB --env staging --remote
   ```

3. **R2 bucket.** Keep it private: do not enable public access or an `r2.dev` URL. Media
   is served only through the Worker's signed, short-lived URLs. Do not add lifecycle
   rules that delete objects. The Worker purges deleted media itself (after 30 days) and
   keeps the newest 30 backups of each tree.

   ```sh
   npx wrangler r2 bucket create family-tree-media-staging --location apac
   ```

4. **Origin and domain.** Set `env.<env>.vars.APP_ORIGIN` to the origin the Worker is
   served on, which is also the web app's origin (the Worker serves both). Staging's
   value is a placeholder: replace `your-subdomain` with your workers.dev subdomain, e.g.
   `https://family-tree.asha-demo.workers.dev`. Google sign-in's redirect URI and
   invite links are built from it. A `*.workers.dev` URL works because the app and the
   API share that one origin (the cookie is host-only). Production's `.invalid` value
   waits for the real domain: add it with the commented `routes` entry, and set
   `"workers_dev": false` once it works.

5. **Sign-in.** No email provider is implemented yet. Staging uses `EMAIL_MODE: "screen"`
   (test sign-in): set the secrets `SCREEN_CODE_EMAILS` (the testers' addresses) and
   `SCREEN_CODE_KEY` (their shared key, `openssl rand -base64 18`), and the sign-in page
   shows the code instead of emailing it, to those testers only. Anyone with the key can
   sign in as any listed address, so keep the list to people who trust each other.
   Production has `EMAIL_MODE: "unconfigured"` (email sign-in answers 503) until a
   provider is added: see the steps in the header of `src/email.ts`; the provider's API
   key must be a secret, never a var. Google sign-in is optional in any environment: set
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (see `docs/deploy-staging.md`).

6. **Check, then deploy with the secret.** `secrets.required` in `wrangler.jsonc` makes
   `wrangler deploy` refuse to run while `SESSION_SECRET` is missing. On the very first
   deploy the Worker does not exist yet, so pass the secret in a temporary file outside
   the repository. Use a different value in every environment.

   ```sh
   pnpm --filter @ft/web build      # at the repository root: the web app the Worker serves
   pnpm run check:bundle
   f=$(mktemp) && chmod 600 "$f"
   printf 'SESSION_SECRET=%s\n' "$(openssl rand -base64 48)" > "$f"
   npx wrangler deploy --env staging --secrets-file "$f"
   rm -f "$f"
   curl -s https://<your staging API host>/health    # {"ok":true}
   ```

## Deploying changes

```sh
pnpm run check:bundle
pnpm --filter @ft/web build                                     # at the repository root
pnpm run db:migrate:staging && pnpm run deploy:staging          # migrations first, then code
pnpm run db:migrate:production && pnpm run deploy:production
```

- **Secrets:** rotate with `npx wrangler secret put SESSION_SECRET --env <env>` (it
  prompts for the value). Rotating invalidates pending sign-in codes and outstanding
  media URLs, which last only minutes, and restarts rate-limit windows. Sessions and
  invite links keep working.
- **Durable Objects:** the `migrations` list in `wrangler.jsonc` is the class history,
  shared by all environments. `TreeDO` has used SQLite storage since tag `v1`. Never edit
  a deployed entry; to rename or delete a class, append a new tag.
- **Rollback:** `npx wrangler rollback --env <env>` restores the previous code version.
  D1 is restored separately, with Time Travel:
  `npx wrangler d1 time-travel restore family-tree-accounts-<env> --timestamp=<ISO time>`.
  Each tree also writes a nightly JSON backup to R2 (`backups/<treeId>/`, the newest 30
  kept). Restoring one is an operator task: there is no route or script yet, only the
  `TreeDO.restoreBackup` RPC (see its comment in `src/tree-do.ts`). To restore in place,
  pass D1's highest mirror seq for the tree. The op log is not in the backup, so nothing
  from before the restore can be undone. A backup taken before an account deletion still
  holds that person's name and claims, so run the deletion again after restoring it.
- **Logs:** Workers Logs keep the server's console output (errors and warnings, written
  without personal data or tokens). Invocation logs are **off**: they would record every
  request URL, and URLs carry invite codes and media tokens (and client IPs would be
  stored too). `npx wrangler tail --env <env>` streams logs live. It shows request URLs,
  so use it only for debugging.

## Importing a family file

`POST /trees/:id/media/fetch-remote` (contract route `fetchRemoteMedia`; `src/remote-media.ts`)
fetches one photo from the old family site's hosts and answers its bytes, for the web app's
"Copy photos from the old site" (the app then resizes and uploads it like any photo). Owner
and admins only, 600 calls an hour per user. The URL must pass `checkRemoteMediaUrl`
(`@ft/api-contract`): https, no credentials or port, and an allowlisted host (the old site's
R2 bucket, `drive.google.com`, `drive.usercontent.google.com`, `lh<digit>.googleusercontent.com`,
`*.storage.live.com`). Redirects are followed by hand, at most 3, each target checked again;
20 s timeout; at most 20 MB (by Content-Length and while reading); the Content-Type must be
an image or generic binary and the first bytes JPEG, PNG, GIF or WebP, which becomes the
answer's type. Errors: 'bad-request' (address not allowed), 'gone' (the old host answered
401/403/404/410), 'unsupported-media-type', 'payload-too-large', 'unavailable'. The URL is
never logged.

Photo thumbnails (`MediaItem.thumb`) are a second upload of kind photo, bound to the photo
in the same record by `src/tree/policy.ts` (`checkThumb`: an own uploaded, unused key of
the same uploader, mime and size) and served by `mediaUrl` with `?variant=thumb`. They count
in the quota, are marked recorded and purged with the photo, erased with it, and copied by
`restoreBackup`.

`POST /trees/:id/import` (contract route `importTree`; `src/import.ts`, `TreeDO.importRecords`,
`src/tree/import.ts`) loads the records of a family file into a new, empty tree. The web
app converts the file in the browser (the legacy site's workbook, GEDCOM or a JSON backup)
and sends only the records; the server never sees the file. Only the owner may import, and
only while the tree has no people (deleted ones included), no other imported kind of
record, no media and no pending suggestion ('conflict' otherwise). The server rewrites
authorship to the owner (Person.createdBy, Note.authorUserId; an Attribute.consent stays
only when the owner gave it), checks every record's row size and the merged state with
core's `validateState` ('validation-failed' listing the first problems by record id), then
applies the records as server ops by the owner: `batch` bodies of about 512 KB each, so each
fits one sync message, all dry-run with `applyOp` before the first is committed. Connected
clients receive them like any commit; history, undo and export work as usual. If a batch
were refused after earlier ones were committed (in practice only a storage failure), the
committed ones are undone and the import answers 'unavailable'; the tree then holds their
deleted records and cannot take another import. The audit row `tree.imported` has counts
only. This route alone accepts bodies up to `MAX_IMPORT_BODY_BYTES` (16 MB, the route's
`maxBodyBytes`), checked on the declared length and while reading; every other route keeps
the 1 MB `MAX_REQUEST_BODY_BYTES`. Imports are rate limited to 20 an hour per user. In
local tests 2,000 people (1 MB) took about 0.6 s and 25,000 people (13 MB) about 4 s.

`GET /trees/:id/import-order` (`importOrder`) answers, per parent, the children in the order the
imported file listed them, read from the import's commits (ids only, and only links the caller
sees; owner, admins and editors). It changes nothing: the app applies it with
`siblings.reorder`. It is empty once the plan's history no longer reaches back to the import.

## The legacy family site deploys separately

`legacy/family-site` is the existing family website (Next.js on Cloudflare Pages). It is
not part of this Worker or of the pnpm workspace. It has its own npm lockfile, its own
`wrangler.toml`, and its own D1 database and R2 bucket. Its Cloudflare Pages project must
have its **root directory set to `legacy/family-site`**, so that Pages builds there with
npm rather than at the repository root. Its build command and output directory are in
`legacy/family-site/SETUP.md` (`npm run pages:build`, output `.vercel/output/static`).
Never point this server at the legacy site's database or bucket.

## Known gaps before a public launch

- No email provider (email sign-in answers 503 when deployed; staging uses test sign-in,
  and Google sign-in can be configured) and no payment provider (checkout answers
  'unavailable').
- Google sign-in trusts the ID token on TLS from Google's token endpoint (OpenID Connect
  Core 3.1.3.7) and does not fetch Google's signing keys. A verified Google address is
  linked to an existing account with the same address.
- Static assets (the web app) are served by Workers Static Assets without the Worker's
  security headers; the app needs its own `_headers` file in `apps/web/dist` for a CSP.
- The real domain is not chosen yet (open decision 4 in the plan). `APP_ORIGIN` and
  `routes` hold placeholders.
- No reminder emails yet (plan §7.5); the cron only sweeps D1 (see Scheduled work).
- A display-name change reaches each tree once (`POST /me`); a tree that cannot be
  reached at that moment keeps the old member name until the user changes it again.
- CI (`.github/workflows/ci.yml`) type-checks and tests every package and runs the bundle
  check on each push and pull request; it does not deploy.
