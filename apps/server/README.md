# @ft/server

The family-tree service's backend: one Cloudflare Worker (Hono) that serves the REST API,
the tree sync WebSocket, invite landing pages and private media. Each family tree lives in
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
| `EMAIL_MODE` | var | Sign-in email delivery (`src/email.ts`): `log`/`test` work only on loopback hosts; anything else is a provider, and none is implemented yet |
| `SESSION_SECRET` | secret | At least 32 random characters. Keys the HMACs of sign-in codes, rate-limit keys and media tokens |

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
pnpm run dev                                # = wrangler dev, on http://localhost:8787
```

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
limit. On 2026-12-21 the bundle was 977 KiB raw and 239 KiB gzip. Startup took about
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
| staging | `--env staging` | `family-tree-staging` | `family-tree-accounts-staging` | `family-tree-media-staging` |
| production | `--env production` | `family-tree-production` | `family-tree-accounts-production` | `family-tree-media-production` |

Each environment is a separate Worker with its own Durable Object namespace, database,
bucket and secret. Nothing is shared, and the config test fails if two environments name
the same database or bucket.

Wrangler environments do **not** inherit `vars`, `secrets`, `durable_objects`,
`d1_databases` or `r2_buckets`, so every environment repeats them in full. Wrangler only
warns when one is missing, but the Worker would then run without that binding, so
`test/deploy-config.test.ts` fails instead. `compatibility_date`, `triggers` (the cron), the Durable Object
`migrations`, `observability` and `upload_source_maps` are inherited from the top level.
Always pass `--env` to `wrangler deploy`. The top level's placeholder database id is not
meant to be deployed.

## First-time setup of an environment (staging shown; repeat with `production`)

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

4. **Origin and domain.** Set `env.staging.vars.APP_ORIGIN` to the web app's origin. The
   `.invalid` value in the file is a placeholder. Serve the Worker on a host that is
   **the same site as the app**, for example a custom domain such as
   `api.staging.example.org` for an app on `staging.example.org`. Use the commented
   `routes` entry. The session cookie is SameSite=Lax and host-only, so browsers send it
   only to a same-site API. `workers.dev` is on the Public Suffix List, so web sign-in
   cannot work against a `*.workers.dev` URL (native bearer clients work anywhere). In
   production, set `"workers_dev": false` once the custom domain works.

5. **Email.** No email provider is implemented yet. Deployed environments therefore have
   `EMAIL_MODE: "unconfigured"`, and sign-in answers 503 until a provider is added: see
   the steps in the header of `src/email.ts`. The provider's API key must be a secret,
   never a var.

6. **Check, then deploy with the secret.** `secrets.required` in `wrangler.jsonc` makes
   `wrangler deploy` refuse to run while `SESSION_SECRET` is missing. On the very first
   deploy the Worker does not exist yet, so pass the secret in a temporary file outside
   the repository. Use a different value in every environment.

   ```sh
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

## The legacy family site deploys separately

`legacy/family-site` is the existing family website (Next.js on Cloudflare Pages). It is
not part of this Worker or of the pnpm workspace. It has its own npm lockfile, its own
`wrangler.toml`, and its own D1 database and R2 bucket. Its Cloudflare Pages project must
have its **root directory set to `legacy/family-site`**, so that Pages builds there with
npm rather than at the repository root. Its build command and output directory are in
`legacy/family-site/SETUP.md` (`npm run pages:build`, output `.vercel/output/static`).
Never point this server at the legacy site's database or bucket.

## Known gaps before a public launch

- No email provider (sign-in answers 503 when deployed) and no payment provider (checkout
  answers 'unavailable').
- The real domain is not chosen yet (open decision 4 in the plan). `APP_ORIGIN` and
  `routes` hold placeholders.
- No reminder emails yet (plan §7.5); the cron only sweeps D1 (see Scheduled work).
- A display-name change reaches each tree once (`POST /me`); a tree that cannot be
  reached at that moment keeps the old member name until the user changes it again.
- CI (`.github/workflows/ci.yml`) type-checks and tests every package and runs the bundle
  check on each push and pull request; it does not deploy.
