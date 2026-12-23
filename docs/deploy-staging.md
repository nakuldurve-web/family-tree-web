# Deploy a test copy (staging) on a free workers.dev address

This guide puts the family-tree app on the internet at a free address like
`https://family-tree.<your-subdomain>.workers.dev`. You do not need a domain name,
DNS settings or an email provider. Sign-in uses **test sign-in**: you list your testers'
email addresses and choose a shared **tester key**. On the sign-in page a tester enters
their address and the key, and the page shows the 6-digit code instead of emailing it.

> **Test sign-in is for private testing only.** Anyone who knows the tester key can sign in
> as *any* address on your list, without access to that mailbox. Give the key only to
> people who trust each other, and do not put real family data in a test copy you would
> mind them seeing. You can also add Google sign-in (see the end of this guide). Each
> person then signs in with their own Google account, and nobody needs the key.

One Cloudflare Worker serves both the web app and the server, at one address. Everything
in this guide fits in Cloudflare's free plan.

Commands are typed in a terminal: Terminal on macOS, a shell on Linux, or PowerShell on
Windows. Cloudflare's website changes from time to time, so menu names in this guide may
differ slightly from what you see.

## The easy way: automatic deploys from GitHub

With this set up, every push to `main` (or to the `claude/vibrant-faraday-yboyab` branch
until it is merged) type-checks and tests everything and then deploys the app. You do not
install anything or type commands on your computer: you add a few **secrets** to the
GitHub repository once. The first deploy creates the database (D1) and the media bucket
(R2) and works out your `workers.dev` address by itself.

The workflow is `.github/workflows/deploy-staging.yml`, and the steps it runs are in
`apps/server/scripts/ci-deploy.mjs`. Until the secrets are added it skips the deploy and
stays green.

### A. Two things to do once in the Cloudflare dashboard

1. Create a free account at https://dash.cloudflare.com/sign-up and verify your email.
2. Open **Workers & Pages** once. If it asks you to choose a `workers.dev` subdomain, pick
   one (for example your family name). Your app will be at
   `https://family-tree.<subdomain>.workers.dev`.
3. Open **R2 Object Storage** once and enable it. Cloudflare may ask for a payment card even
   though the free tier costs nothing at this size (it may not; this guide could not check).

### B. Create the Cloudflare API token

This is the key GitHub uses to deploy on your behalf.

1. In the Cloudflare dashboard, open **My Profile** (top right) → **API Tokens** →
   **Create Token**.
2. Next to **Edit Cloudflare Workers**, click **Use template**.
3. Under **Permissions**, click **+ Add more** and add **Account** → **D1** → **Edit**.
   The template already has Workers Scripts and Workers R2 Storage.
4. Under **Account Resources**, choose your account. Under **Zone Resources**, choose
   **All zones** (you have none; this is fine).
5. **Continue to summary** → **Create Token**, then copy the token. Cloudflare shows it
   only once.

Also copy your **Account ID**: it is shown on the right-hand side of the
**Workers & Pages** overview page (and in the dashboard's address bar after `/`).

### C. Add the secrets to the GitHub repository

On GitHub, open the repository → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret**, and add each of these (name exactly as written):

| Secret | Required? | What to put in it |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | yes | The token from step B. |
| `CLOUDFLARE_ACCOUNT_ID` | yes | Your account ID from step B. |
| `SESSION_SECRET` | yes | A long random value, at least 32 characters. Use a password manager's generator (48+ characters), or run `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"`. Never reuse it anywhere else. |
| `SCREEN_CODE_EMAILS` | for test sign-in | Your testers' email addresses, separated by commas, e.g. `you@gmail.com, cousin@gmail.com`. |
| `SCREEN_CODE_KEY` | for test sign-in | The tester key you will give your family, at least 12 characters. Anyone with it can sign in as any listed address, so share it privately. |
| `GOOGLE_CLIENT_ID` | optional | From Google Cloud, for "Sign in with Google" (see the Google section below). |
| `GOOGLE_CLIENT_SECRET` | optional | From Google Cloud, with the client ID. |

Without the two test sign-in secrets or the two Google secrets, the app deploys but nobody
can sign in.

Optional **variable** (same page, **Variables** tab): `APP_ORIGIN`, only if you want an
address other than the automatic `https://family-tree.<subdomain>.workers.dev`.

GitHub never shows a secret again after you save it, and it hides secrets in the logs.
The deploy passes them straight to Cloudflare as Worker secrets.

### D. Run the first deploy

Push any commit to the branch, or open the **Actions** tab → **Deploy staging** → the
latest run → **Re-run all jobs**. It takes about 5–10 minutes (most of it is the tests).
When it finishes, the run's summary shows the app's address. Open it on your phone and sign
in with a listed email and the tester key.

### E. Later

- **New code** deploys by itself on every push. A failing test stops the deploy, and the
  old version keeps running.
- **Change the testers or the key:** edit the secret on GitHub, then re-run the latest
  deploy. Deleting a secret on GitHub does not remove it from the Worker; to turn test
  sign-in off, set `SCREEN_CODE_KEY` to a new value nobody has, or delete it in the
  Cloudflare dashboard (Worker → Settings → Variables and Secrets).
- **Logs:** Cloudflare dashboard → Workers & Pages → `family-tree` → **Logs**.

The rest of this guide is the manual way: deploying from your own computer with
`wrangler`. Skip it if you use the GitHub deploy.

## 1. Create a free Cloudflare account

Sign up at https://dash.cloudflare.com/sign-up and confirm your email address. The free plan
is enough. You do not need to add a website or domain. Skip any step that asks for one.

## 2. Install Node.js and pnpm

1. Install **Node.js 20 or later** (the "LTS" version) from https://nodejs.org. Check it in
   a new terminal:
   ```sh
   node --version        # v20.x or later
   ```
2. Install **pnpm** (the package manager this project uses):
   ```sh
   npm install -g pnpm@10
   pnpm --version        # 10.x
   ```
   If that fails with a permissions error on macOS or Linux, run `corepack enable pnpm`
   instead.
3. Install **git** if you do not have it (https://git-scm.com).

## 3. Get the code and install it

```sh
git clone <the repository URL> family-tree
cd family-tree
pnpm install
```

From now on, "the repository" means this `family-tree` folder.

## 4. Log in to Cloudflare from the terminal

```sh
cd apps/server
npx wrangler login
```

A browser window opens. Allow access. Run every `wrangler` command below from
`apps/server`.

## 5. Find your workers.dev subdomain

Every Cloudflare account has a free subdomain such as `asha-demo.workers.dev`. To find it, go
to the dashboard, then **Workers & Pages**. The subdomain is shown on the overview page or
under its settings (names may differ slightly). If you have never created a Worker,
Cloudflare may ask you to choose a subdomain the first time you open that page or deploy.
Choose any free name.

Your staging address will be:

```
https://family-tree.<your-subdomain>.workers.dev
```

If you cannot find the subdomain, continue anyway. The first deploy (step 11) prints the
full address, and you can fix step 8 and deploy again.

## 6. Create the database (D1)

```sh
npx wrangler d1 create family-tree-accounts-staging
```

The output shows a `database_id`, a long id like `1a2b3c4d-....`. Open
`apps/server/wrangler.jsonc` in a text editor. Find `"family-tree-accounts-staging"` and
replace the zeros on the next lines with your id:

```jsonc
"database_name": "family-tree-accounts-staging",
// REPLACE with the id printed by `wrangler d1 create family-tree-accounts-staging`.
"database_id": "1a2b3c4d-....",
```

If wrangler offers to add the database to your configuration for you, answer **no**. The
file already has it, and only the id has to be pasted.

## 7. Create the media bucket (R2)

```sh
npx wrangler r2 bucket create family-tree-media-staging
```

R2 stores uploaded photos. Its free tier is generous, but Cloudflare **may** ask you to
enable R2 in the dashboard first (**R2 Object Storage**). It may also ask for a payment
method, even though usage within the free tier costs nothing. If the command fails with a
message about R2 not being enabled, enable it in the dashboard and run the command again.
Keep the bucket private: do not turn on public access.

## 8. Set the address in the configuration

In `apps/server/wrangler.jsonc`, find `env.staging.vars.APP_ORIGIN` and put your address
there. Use `https://`, no trailing slash, and your own subdomain:

```jsonc
"APP_ORIGIN": "https://family-tree.asha-demo.workers.dev",
```

Leave `"EMAIL_MODE": "screen"` as it is. That is test sign-in.

## 9. Create the database tables

```sh
pnpm run db:migrate:staging
```

Answer **yes** if it asks to continue. It applies the files in `apps/server/migrations/` to
your new database.

## 10. Prepare the secrets

The server needs three private values. They are never stored in the repository.

- `SESSION_SECRET`: a long random string. It protects sign-in codes and links.
- `SCREEN_CODE_EMAILS`: your testers' email addresses, separated by commas, e.g.
  `asha@example.com, ravi@example.com`. Only these addresses can use test sign-in.
- `SCREEN_CODE_KEY`: the tester key you will share with them, at least 12 characters.

Generate the two random values (run the command twice):

```sh
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"   # for SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(12).toString('base64url'))" # for SCREEN_CODE_KEY
```

Create a text file **outside the repository folder**, for example
`staging-secrets.env` in your home folder, with these three lines (your own values):

```
SESSION_SECRET=paste-the-first-random-value-here
SCREEN_CODE_EMAILS=asha@example.com, ravi@example.com
SCREEN_CODE_KEY=paste-the-second-random-value-here
```

## 11. Build the web app and deploy

From the repository root:

```sh
pnpm --filter @ft/web build
```

Then, from `apps/server`, deploy with the secrets file. The first deploy needs the file,
because the server refuses to deploy without `SESSION_SECRET`:

```sh
cd apps/server
npx wrangler deploy --env staging --secrets-file ~/staging-secrets.env
```

On Windows, write the full path to the file instead of `~/staging-secrets.env`.

The output ends with your address, `https://family-tree.<your-subdomain>.workers.dev`.
If it differs from what you put in step 8, correct `APP_ORIGIN` and deploy again (step 13).

Then **delete the secrets file**. Cloudflare keeps the secrets now. Keep the tester key
somewhere safe, such as a password manager, so you can share it.

## 12. Open the app and sign in

1. Open your address in a browser. Check that `https://<your address>/health` shows
   `{"ok":true}`.
2. On the sign-in page, enter one of the listed email addresses and the tester key. The
   page shows a 6-digit code. Enter it to sign in.
3. Send the address and the tester key to your testers privately.

If sign-in says it is "limited to invited testers", the address is not on the list or the
key is wrong. If it says sign-in is unavailable, a secret is missing, or the key is shorter
than 12 characters.

## Importing your family

Instead of typing everyone in, the owner of a new tree can load a whole family file. To
bring over the old family website's spreadsheet after deploying:

1. Sign in and create a **new** tree (for example "Joshi family", kinship terms in Marathi).
   Importing works only while the tree is empty.
2. On the "Start with yourself" screen, tap **Import a family file** (it is also in the
   tree's **⋯** menu, greyed out once the tree has people).
3. Tap **Choose a file** and pick `legacy/family-site/data.xlsx` from your computer (the copy
   in your clone of this repository). The file is read in your browser; only the family
   records are sent to the server, and nothing is written to the repository.
4. Check the preview: how many people, couples, parent links and notes it found, the photos
   it leaves out (they are copied in the next step), and the list of things to check after
   importing (guessed sexes, merged duplicates, odd names). The list names your relatives;
   it stays in your browser.
5. Tap **Import N people**. When it is done, the screen offers **Copy N photos from the old
   site** if the spreadsheet links photos (see the next section), then **Find myself in the
   list**: pick yourself and tap **This is me**. The tree then shows what you call everyone.

The same button takes a GEDCOM file (`.ged`, exported from Ancestry, MyHeritage,
FamilySearch, Gramps and most family tree programs) or a backup downloaded from this app
(`.json`). One import can carry up to 16 MB of records, about 30,000 people. If the server
refuses the file because it breaks a tree rule (for example someone listed as their own
ancestor), nothing is imported and the problems are listed by record id; fix the file or
ask for help. To try again from scratch, delete the tree and create a new one.

The Workers Free plan limits CPU time per request. A family of a few thousand people
imports in well under a second of server time in local tests (2,000 people: about 0.6 s;
25,000 people: about 4 s, measured locally). A very large file may exceed the Free plan's
limit; if the import then fails with a server error, nothing was stored in most cases, but
if the tree shows some of the people, delete it and import into a new tree on the Paid plan.

## Copy photos from the old site

The old website showed photos straight from Google Photos, OneDrive, Google Drive and its
own public R2 bucket. The app keeps photos private, so they are copied into the tree's own
storage, where each photo is seen only by people allowed to see that person's photos. Only
the tree's owner and admins can do this.

**Right after the import** (step 5 above):

1. Tap **Copy N photos from the old site**, then **Copy N photos**.
2. Keep the window open while it works. It copies three photos at a time and shows a
   progress bar; **Pause** and **Stop** keep what was copied so far.
3. When it says **Finished**, look at **Photos that could not be copied**: "no longer at its
   old address" means the old link is dead (nothing to copy); "the old site did not answer"
   is worth **Try the failed ones again** later.

**For a tree imported earlier** (or to finish a copy that was stopped):

1. Open the tree's **⋯** menu and tap **Copy photos from the old site**.
2. Tap **Choose the old site's spreadsheet** and pick `legacy/family-site/data.xlsx` again.
   It is read in your browser; nothing is sent but the photos.
3. The app matches the spreadsheet's people to the tree's people by their names (in English
   and Devanagari), parents, spouses and sex. Confident matches are taken (open "N people
   were found in this tree" to check them); under **Who are these people?** pick the right
   person for each remaining one, or leave **Skip**.
4. Tap **Copy N photos**. Photos copied before are skipped automatically (each copy
   remembers a fingerprint of its old address, never the address itself), so running it
   again only copies what is missing.

Afterwards each person's first photo is their profile photo (on the tree cards, in their
panel and in the People list). Open a photo and tap **Use as profile photo** to choose
another, and use **Who can see it** to restrict a photo to editors, admins or the person
themselves. The old links themselves stay public until the old site and its bucket are
taken down: do that once the copy is complete.

Photos can also be added in the app: open a person and tap **Add photo** (on a phone this
offers the camera too). Photos are resized on the device to at most 2048 pixels and saved as
JPEG. An iPhone's photo picker normally hands over a JPEG; a HEIC file the browser cannot
open gets a short explanation of how to share it as JPEG instead.

Someone signed in with Google can also open their own card and tap **Use my Google photo**
(saves a copy as their profile photo) or **Add my email to my card** (only they and the
tree's admins see it). Neither happens unless they tap it. Anyone who signed in before this
was added must sign out and sign in with Google once more for their picture to appear.

## 13. Later changes

- **Deploy new code:** at the repository root, run `git pull` and
  `pnpm --filter @ft/web build`. Then run `pnpm run db:migrate:staging` and
  `pnpm run deploy:staging` from `apps/server`.
- **Change the testers:** `npx wrangler secret put SCREEN_CODE_EMAILS --env staging`. It asks
  for the new list, and the change applies within seconds. Use `SCREEN_CODE_KEY` the same
  way to change the key. Do this if it leaked, then share the new key.
- **Logs:** `npx wrangler tail --env staging` shows the server's log while you use the app.

## Add Google sign-in (optional, test mode, up to 100 testers)

With Google sign-in, each tester signs in with their own Google account, and nobody needs
the tester key. Google lets an app in **testing** mode be used by up to 100 Google accounts
that you list as test users, without Google reviewing the app. Test sign-in keeps working
alongside it.

1. Go to https://console.cloud.google.com and sign in with your Google account.
2. **Create a project** (project menu at the top, then **New project**). Name it e.g.
   "Family tree staging".
3. Set up the **OAuth consent screen** (under **APIs & Services**, or **Google Auth Platform**;
   names may differ slightly):
   - User type / audience: **External**.
   - App name and support email: anything you like, e.g. "Family tree (test)".
   - Leave the publishing status as **Testing**.
   - Under **Test users**, add the Google email addresses of everyone who should be able to
     sign in, up to 100. Other accounts are refused by Google.
   - Scopes: the default `openid`, `email` and `profile` are all the app asks for.
4. Create the credentials: **Credentials**, then **Create credentials**, then **OAuth client
   ID** (names may differ slightly; newer consoles call it **Clients**, then **Create
   client**):
   - Application type: **Web application**.
   - **Authorized JavaScript origins:** your address,
     `https://family-tree.<your-subdomain>.workers.dev`.
   - **Authorized redirect URIs:**
     `https://family-tree.<your-subdomain>.workers.dev/auth/google/callback`.
     For local development, also add `http://localhost:5173/auth/google/callback`.
   - Create it, then copy the **Client ID** and the **Client secret**.
5. Give them to the server. **If you deploy from GitHub:** add them as the repository
   secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (step C above) and re-run the
   latest deploy. **If you deploy by hand:** from `apps/server` (each command asks for the value):
   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID --env staging
   npx wrangler secret put GOOGLE_CLIENT_SECRET --env staging
   ```
6. Reload the app. The sign-in page now offers **Sign in with Google**.

**Before you invite family:** open the consent screen's **Audience** page and choose
**Publish app**, so its status is **In production**. While it is **Testing**, an invited
relative who is not on the test-user list may be refused ("Access blocked") or see a warning.
The app asks only for `openid`, `email` and `profile`, which are not sensitive scopes, so no
scope review is needed; Google may ask for a brand check before it shows a logo.

If Google shows "Access blocked" or "app has not completed the Google verification
process", the account is not on the test-user list. A `redirect_uri_mismatch` error means
the redirect URI in step 4 does not exactly match your address plus
`/auth/google/callback` (check `https`, the subdomain, and that there is no trailing slash),
or `APP_ORIGIN` in `wrangler.jsonc` is wrong.

A Google account whose address already has an account (from test sign-in) signs in to that
same account.

## Local development

No Cloudflare account is needed for this. Data stays on your computer.

```sh
cd apps/server
cp .dev.vars.example .dev.vars      # then put a random SESSION_SECRET in .dev.vars (step 10's command)
pnpm run db:migrate:local
cd ../..
pnpm --filter @ft/server dev        # the server, on http://localhost:8787
pnpm --filter @ft/web dev           # in a second terminal: the web app
```

Open http://localhost:5173. Sign-in codes are printed in the server's terminal (look for
`[email:log]`). To try Google sign-in locally, put `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` in `apps/server/.dev.vars`. The redirect URI
`http://localhost:5173/auth/google/callback` must be in the Google client (step 4 above).

To try "Copy photos from the old site" locally without touching the real photo hosts, the
browser test `pnpm --filter @ft/web e2e:photos` serves generated photos from
`http://127.0.0.1:8899`; start the server with
`cd apps/server && pnpm dev --port 8787 --var EMAIL_MODE:screen --var REMOTE_MEDIA_TEST_ORIGINS:http://127.0.0.1:8899`
(the test's header has the full steps).
`REMOTE_MEDIA_TEST_ORIGINS` works only for loopback addresses on a server reached at a
loopback address, and must never be set in `wrangler.jsonc` (a test checks this).
