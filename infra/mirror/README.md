# `@watts/mirror` — production backup + local mirror

For whoever holds production access. It has three jobs:
1. Back up production to your machine: every table, every Blob file, and an inventory report.
2. Restore any backup into a local **mirror** database.
3. Toggle the local app between your dev data and the mirror.

Most of the time you only need one command: **`pnpm mirror:refresh`** does all three, then applies your branch's migrations (see [Refreshing the mirror](#refreshing-the-mirror)).

Production is only ever **read**:
- The database is copied inside a `READ ONLY` transaction.
- Storage is only listed and downloaded.

The restore only ever writes to your **local** Postgres and MinIO, and refuses anything else.

## One-time setup

Create `~/.watts/production.env` (on Windows, `C:\Users\<you>\.watts\production.env`). It lives outside the repo, so it can't be committed, and nothing loads it automatically. Copy the values from Vercel → Settings → Environment Variables (Production):

```dotenv
# Neon's direct (unpooled) connection string: Vercel's DATABASE_URL_UNPOOLED
DATABASE_URL_UNPOOLED=postgres://…
# …or just DATABASE_URL. If it's the pooled one (host has "-pooler"), the backup drops
# "-pooler" from the host and reads over the direct endpoint instead.
# DATABASE_URL=postgres://…
STORAGE_PROVIDER=vercel
BLOB_READ_WRITE_TOKEN=vercel_blob_rw_…
# only if production uses a second (public) Blob store:
# BLOB_RW_TOKEN_PUBLIC=vercel_blob_rw_…
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm mirror:refresh` | **The usual one.** Backup → restore → `mirror:use` → `pnpm db:migrate`, then prints the backup's time and row counts. |
| `pnpm prod:backup` | Snapshot production into `~/Desktop/WATTS production backup`. Only new or changed files are downloaded. |
| `pnpm mirror:restore` | Build the local database `watts_mirror` from the latest snapshot and copy its files into MinIO. |
| `pnpm mirror:use` | Point the app at the mirror (edits a marked block in `.env.local`). Restart `pnpm dev`. |
| `pnpm mirror:use -- --dev` | Back to your normal dev database. |
| `pnpm mirror:use -- --status` | Which database is active, and how old the mirror is. |
| `pnpm mirror:report` | Re-write the inventory report for the latest snapshot. |

Useful options:
- **`mirror:refresh`:** takes `--skip-files`, `--skip-private`, `--scrub`, `--db`, `--dest` and `--source-env`, and passes each one to the step that uses it.
- **`prod:backup`:**
  - `--skip-files`: database only
  - `--skip-private`: leave out résumés and private photos
  - `--dest=…`: back up somewhere else
  - `--source-env=…`: use a different env file
- **`mirror:restore`:**
  - `--from=<snapshot folder>`: an older snapshot, for an "outdated" mirror
  - `--db=<name>`: keep several mirrors side by side
  - `--scrub`: anonymise emails, birthdays, phone numbers and IEEE numbers, and leave résumés out
  - `--skip-files`

## Refreshing the mirror

```bash
pnpm mirror:refresh
```

Run it from your main checkout, where `./.env` points at local Docker Postgres. It stops at the first step that fails, before the next step starts. The steps:

1. **`prod:backup`** takes a new read-only snapshot.
2. **`mirror:restore --from=<that snapshot>`** rebuilds `watts_mirror` from it.
3. **`mirror:use`** points `./.env.local` at the mirror.
4. **`pnpm db:migrate`** applies the branch's migrations that production doesn't have yet. This step runs *after* `mirror:use` because drizzle-kit reads `DATABASE_URL` from `./.env.local`. Run any earlier, it would migrate your dev database. It also refuses to run unless `./.env.local` points at the local mirror.

At the end it prints the backup's timestamp and a table of row counts, production vs. mirror. A `! differs` row usually means that table didn't load; the restore output above it says why.

**How old is my mirror?** The restore records which backup the mirror came from. `mirror:use` and `mirror:use -- --status` print its age, with a warning once it's more than 7 days old. A mirror restored before this existed shows "age unknown"; refresh it once.

**Discord bot safety.** `mirror:use` also writes `DISCORD_EVENT_SYNC_ENABLED=false` into its block in `.env.local`. The bot reads `.env.local` too, and its orphan cleanup deletes Discord events its database doesn't know about. The mirror is a stale copy, and the local `MAIN_SERVER_ID` is the real IEEE UCF server. `mirror:use -- --dev` removes the block, which puts back whatever setting you had before.

### If the backup stalls

The backup reads over Neon's **direct** endpoint. It uses `DATABASE_URL_UNPOOLED` if set; otherwise it takes `DATABASE_URL` with `-pooler` removed from the host. Over the pooled endpoint (PgBouncer), the table-by-table `COPY` stalled partway and never returned.

The backup also gives up if the database sends nothing for 60 seconds, so a stall ends in an error rather than a hang. When that happens it deletes the half-written snapshot. Restore always skips snapshots that have no `manifest.json`.

## What's in a backup

```
WATTS production backup/
  files/<public|private>/<key>   current copy of every storage object
  files/index.json
  snapshots/<date-time>/
    manifest.json                tables, columns, row counts, migrations, file list
    db/<table>.copy              table data (Postgres COPY text format)
    REPORT.md                    inventory: files by folder, where the DB references them,
                                 missing files, unreferenced files, external links
```

What isn't in it:
- the `sessions` table (live logins)
- the OAuth tokens in `accounts`, which are blanked

Everything else is a faithful copy, **including members' personal data and résumés**, so keep the folder private. It is not a replacement for Neon's point-in-time restore, which remains the disaster-recovery path.

## How the mirror is built

1. It drops and recreates the mirror database, then applies **the current branch's** migrations.
2. It loads each table: rows are staged as text, then inserted with casts. Any row the branch's schema rejects is reported and that table is skipped, rather than half-loaded.
   - Columns production has but the branch doesn't are dropped.
   - Columns the branch adds get their defaults.
   - So restoring on a feature branch shows how production data looks after that branch's migrations.
3. It copies files into local MinIO, and rewrites production Blob URLs to local MinIO URLs.

Sessions aren't copied, so sign in again with Discord. Your Discord account maps to your production user.

## Handing off to the next site admin

Production access belongs to whoever runs the website this year. When that changes, work through this list with the outgoing and incoming admin **together**. Never send tokens or connection strings over Discord, email or chat. The new admin copies them straight from the dashboards below once they have access.

### 1. Give the new admin access

| System | What to grant | What it's for |
| --- | --- | --- |
| **Vercel** (website project) | Team member with access to the project | Deploys, env vars, Blob stores. The Neon `DATABASE_URL_UNPOOLED` and both Blob tokens are read from here. |
| **Neon** (through the Vercel integration) | Access to the project/branch | Point-in-time restore, and resetting the database password |
| **GitHub** (`IEEE-UCF/WATTS`) | Repo admin, **and** a Required reviewer on the `production` environment | Merging, and approving the gated `migrate` job ([DEPLOY.md §5](../../apps/ieeeucfcom/DEPLOY.md)) |
| **Discord developer portal** | Team member on the *website's* OAuth app (and the bot's app, if they run the bot) | Sign-in redirect URIs and client secret |
| **Google Cloud** (only if calendar sync is on) | Access to the service account's project | `GOOGLE_SERVICE_ACCOUNT_JSON` |
| **The website itself** | `administrator` in `/admin/members` | Every admin page, including `/admin/site-content` |

### 2. The new admin sets up backups

1. Create `~/.watts/production.env` (see [One-time setup](#one-time-setup)), copying values from Vercel → Settings → Environment Variables (Production):
   - `DATABASE_URL_UNPOOLED` = Vercel's `DATABASE_URL_UNPOOLED` (the host has no `-pooler`)
   - `BLOB_READ_WRITE_TOKEN` = the **private** store's token
   - `BLOB_RW_TOKEN_PUBLIC` (or `PUBLIC_READ_WRITE_TOKEN`) = the **public** store's token
   - `STORAGE_PROVIDER=vercel`
2. Run `pnpm mirror:refresh`, then check that the snapshot's `REPORT.md` looks sane.
3. Keep refreshing weekly, and before any risky migration or import. `mirror:use` warns once the mirror is over 7 days old.

### 3. The outgoing admin hands back

1. Delete the local backup folder (`~/Desktop/WATTS production backup`) and `~/.watts/production.env`. The backup contains members' personal data and résumés.
2. Revoke their access in each system from the table above. Remove their `administrator` flag if they are no longer an officer.
3. Rotate the secrets they held. Update each new value everywhere it's used, then redeploy.
   - **Neon database password:** update Vercel's `DATABASE_URL*` variables, and the GitHub `production` environment secret `PROD_DATABASE_URL_UNPOOLED`.
   - **Both Blob tokens,** where Vercel allows it: update the Vercel env vars.
   - **`NEXTAUTH_SECRET`:** this signs everyone out.
   - **The Discord client secret.**

### Things worth knowing (as of 2026-09)

- **Blob stores:** production has two. One is **private** (event photos, résumés); the other is **public** (event flyers, website images). Vercel names the public token `PUBLIC_READ_WRITE_TOKEN`, but the site reads `BLOB_RW_TOKEN_PUBLIC`, so keep both set to the same value.
- **Legacy table:** production has an extra `resumes` table from before this repo. It is kept on purpose; don't drop it.
- **Duplicate accounts:** some people have several accounts with the same name (test accounts). When linking officer profiles, pick the account that is actually used.
- **Migrations before merging:** when a PR adds columns to a table the site already reads, run the migration **before** merging. Vercel deploys immediately, while the `migrate` job waits for approval.
