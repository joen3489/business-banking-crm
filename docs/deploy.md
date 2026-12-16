# Deploy

To run the CRM on an internal VM, follow [self-hosting.md](self-hosting.md). This page describes the Railway pilot and the settings both setups share.

The pilot runs as its own Railway service (root directory `crm`, separate from the concept's service) built from `deploy/Dockerfile` (`railway.json` at the root of `crm/`, with a copy in `deploy/railway.json`; its watch pattern `/crm/**` redeploys only on changes under `crm/`, so the concept site's root `railway.json` does not decide when the CRM deploys), on a volume at `/data`, with Litestream streaming the SQLite database to an S3-compatible bucket. It holds fictional data only until the credit union's vendor and security review approves real member data and a hosting decision is made.

## Build and start

- `deploy/Dockerfile` builds from `node:24-bookworm-slim` in three stages: fetch Litestream 0.5.17 and check its pinned SHA-256; `npm ci`, `npm run verify` (a failing check fails the build) and prune dev dependencies; a runtime image holding `src/`, production `node_modules`, Litestream and the deploy scripts.
- `deploy/entrypoint.sh` fixes ownership of `/data`, drops to the `node` user, restores the latest replica into an empty volume, then runs `node src/server.ts` under `litestream replicate`. In production it refuses to start without the Litestream variables.

## Settings

| Variable | Required | Value |
| --- | --- | --- |
| `NODE_ENV` | yes | `production` (set by the image). |
| `CRM_AUTH_MODE` | yes | `entra`. `local` is refused in production. |
| `CRM_PUBLIC_ORIGIN` | yes | The service's https origin, for example `https://crm-pilot.example.org`. |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | yes | From the credit union's Entra app registration (see `docs/auth.md`). |
| `CRM_MAIL_KEY` | yes | Base64 of 32 random bytes (`openssl rand -base64 32`); seals Outlook refresh tokens. The service refuses to start without it (see `docs/mail.md`). |
| `CRM_STAFF_EMAIL_DOMAINS` | yes | Comma-separated credit union email domains; mail only among these is internal and never logged. The service refuses to start in Entra mode without it. |
| `CRM_TIME_ZONE` | no | IANA time zone for form times, timelines and "today"; default `America/New_York`. An unknown name stops the service at startup. |
| `CRM_ALLOW_DEMO` | no | `1` lets `CRM_AUTH_MODE=demo` run when `NODE_ENV=production`, for a demo VM only; refused whenever `ENTRA_CLIENT_SECRET` is set (see `docs/demo.md`). |
| `CRM_DEMO_REBUILD` | no | `1` (demo mode only) rebuilds the fictional demo database at `CRM_DB_PATH` from the seed at every start, so a hosted demo always starts clean and current. |
| `CRM_DEMO_ACCESS_CODE` | no | Demo mode only: the code visitors type beside the sample user they pick (at least 8 characters; shorter stops the service). Only its hash is kept in memory. Wrong codes are throttled per client and overall (see `docs/demo.md`). |
| `CRM_MAIL_SYNC` | no | `1` starts the five-minute Outlook sync. Also runs the sequence runner (`docs/sequences.md`). |
| `CRM_MS_FILES` | no | `1` turns on OneDrive files: consent also asks for `Files.ReadWrite` (see `docs/files.md`). |
| `CRM_MS_LIBRARY` | no | `1` turns on the team library: consent also asks for `Sites.Selected`, or for `Files.ReadWrite.All` when `CRM_MS_LIBRARY_SCOPE=Files.ReadWrite.All`. No other scope value is accepted and the service refuses to start with one (see `docs/files.md`). |
| `CRM_SHARE_NOTIFY` | no | `1` lets Graph email the person a folder is shared with at reassignment; default off. |
| `CRM_MS_CALENDAR` | no | `1` turns on calendar sync: consent also asks for `Calendars.Read` (see `docs/calendar.md`). |
| `CRM_OCR` | no | `1` lets bankers fill a business card from a photo, using Tesseract installed on the server (see `docs/self-hosting.md`). Default off. |
| `CRM_OCR_COMMAND` | no | The text-reading program; default `tesseract`. |
| `CRM_CARD_PHOTOS_DIR` | no | Where card photos wait, at most an hour, before they are saved to OneDrive; default a `card-photos` folder beside the database. |
| `CRM_MS_FILES_PARENT` | no | The OneDrive path new record folders go under; default `CRM Deals`. |
| `CRM_MS_SEND` | no | `1` turns on sending email from the CRM: consent also asks for `Mail.Send` (see `docs/email.md`). Also required for sequences. |
| `CRM_CONCEPT_SECRET` | for intake | At least 32 bytes; shared with the concept app as its `CRM_INTAKE_SECRET`. Without it `/api/intake/concept` answers 503. |
| `CRM_CONCEPT_SECRET_PREVIOUS` | no | The previous secret, accepted during rotation. |
| `CRM_CONCEPT_ORIGIN` | for intake | The concept app's https origin; room and memo links are built on it. |
| `CRM_HOST`, `CRM_PORT` | no | Address and port the server listens on; default `127.0.0.1` and `4410` (the image sets `0.0.0.0`). |
| `LITESTREAM_DISABLED` | no | `1` lets the image start in production without Litestream, for a host that relies on local backups (`npm run backup`). |
| `CRM_BACKUP_DIR` | no | Folder `deploy/backup.sh` writes to when no folder is given. |
| `CRM_DB_PATH` | no | `/data/workspace.db` (set by the image). |
| `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`, `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_SECRET_ACCESS_KEY` | yes, unless `LITESTREAM_DISABLED=1` | The backup bucket and an API token for it. `LITESTREAM_PATH` defaults to `workspace`. |

## Runtime

- Logs: one JSON line per request on stdout (route pattern, status, milliseconds, user id and role; no query strings, bodies, emails or names). Requests over 500 ms and server errors have `level: "warn"`.
- Health check: `GET /healthz` answers `{"ok":true}` (or false) to anyone; the full JSON with `ok`, `db`, `migrations`, `lastSyncAt`, `mailSyncAgeSeconds` and `version` goes only to a check made on the server itself (a loopback connection with no `X-Forwarded-For` or `Forwarded` header). The status is 200 when the database answers and every migration has run, 503 otherwise. A mail sync age well over five minutes while `CRM_MAIL_SYNC=1` means the runner is stuck or every connection is failing.
- Shutdown: on SIGTERM the server stops its timers and mail sync, finishes open requests, checkpoints the WAL and closes the database before exiting.
- Idempotency receipts are kept for 7 days and skipped-mail counts for 14; a daily job prunes both.

## Encryption at rest

The database file, its Litestream replica and every backup copy hold the member directory, member and loan numbers, logged mail and the audit log in plain form; only mailbox refresh tokens are sealed (AES-256-GCM with `CRM_MAIL_KEY`). The CRM does not encrypt the file itself, so encryption at rest is a hosting requirement, not optional:

- The data disk (the volume holding `CRM_DB_PATH` and `data/`) is encrypted: BitLocker on Windows, LUKS or the cloud provider's disk encryption on Linux.
- The backup target is encrypted: an encrypted file share, or an Azure Storage account or bucket with encryption at rest. Its credential is scoped to that one container or share and kept with the service settings, not in the backups.
- Key custody: `CRM_MAIL_KEY`, `ENTRA_CLIENT_SECRET` and the disk and bucket keys are kept apart from the backups (a secrets vault or the service's protected settings file), and IT records who holds them.
- Rotating `CRM_MAIL_KEY`: generate a new key (`openssl rand -base64 32`), set it and restart. Refresh tokens sealed with the old key no longer open, so each connected banker's mailbox shows "Reconnect Outlook" and sync for that mailbox pauses until they click it once; nothing else is lost. Rotate when someone who held the key leaves, and at least yearly. Old backups still hold tokens sealed with the old key; they expire with Microsoft's refresh-token lifetime (90 days of no use), or revoke them in Entra (Users, Revoke sessions).

The full procedure is in `docs/self-hosting.md` (Backups, Encryption at rest).

## Backups and restore drill

- `npm run backup -- <folder>` (or `sh deploy/backup.sh <folder>`) writes an online copy of the database, checks it with `PRAGMA integrity_check` and `foreign_key_check`, and keeps 14 daily and 8 weekly copies (`src/ops/backup.ts`). A copy that fails its check is deleted and the command exits 1. Scheduling is in `docs/self-hosting.md`.
- `npm run restore-drill` restores the latest Litestream replica to a temporary file; `npm run restore-drill -- <file>` checks a local backup copy instead. Both run `deploy/check-db.mjs`: integrity check, foreign key check, the schema version against the migrations in this release, and row counts of the main tables.
