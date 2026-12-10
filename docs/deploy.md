# Deploy

The pilot runs as its own Railway service (root directory `crm`, separate from the concept's service) built from `deploy/Dockerfile` (`deploy/railway.json`), on a volume at `/data`, with Litestream streaming the SQLite database to an S3-compatible bucket. It holds fictional data only until the credit union's vendor and security review approves real member data and a hosting decision is made.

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
| `CRM_MAIL_SYNC` | no | `1` starts the five-minute Outlook sync. |
| `CRM_MS_FILES` | no | `1` turns on OneDrive files: consent also asks for `Files.ReadWrite` (see `docs/files.md`). |
| `CRM_MS_CALENDAR` | no | `1` turns on calendar sync: consent also asks for `Calendars.Read` (see `docs/calendar.md`). |
| `CRM_MS_FILES_PARENT` | no | The OneDrive path new record folders go under; default `CRM Deals`. |
| `CRM_MS_SEND` | no | `1` turns on sending email from the CRM: consent also asks for `Mail.Send` (see `docs/email.md`). |
| `CRM_CONCEPT_SECRET` | for intake | At least 32 bytes; shared with the concept app as its `CRM_INTAKE_SECRET`. Without it `/api/intake/concept` answers 503. |
| `CRM_CONCEPT_SECRET_PREVIOUS` | no | The previous secret, accepted during rotation. |
| `CRM_CONCEPT_ORIGIN` | for intake | The concept app's https origin; room and memo links are built on it. |
| `CRM_DB_PATH` | no | `/data/workspace.db` (set by the image). |
| `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`, `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_SECRET_ACCESS_KEY` | yes | The backup bucket and an API token for it. `LITESTREAM_PATH` defaults to `workspace`. |

## Runtime

- Logs: one JSON line per request on stdout (route pattern, status, milliseconds, user id and role; no query strings, bodies, emails or names). Requests over 500 ms and server errors have `level: "warn"`.
- Health check: `GET /healthz` returns 200 with `mailSyncAgeSeconds` when the database answers `SELECT 1`, and 503 otherwise. A mail sync age well over five minutes while `CRM_MAIL_SYNC=1` means the runner is stuck or every connection is failing.
- Shutdown: on SIGTERM the server stops its timers and mail sync, finishes open requests, checkpoints the WAL and closes the database before exiting.
- Idempotency receipts are kept for 7 days and skipped-mail counts for 14; a daily job prunes both.

## Restore drill

`npm run restore-drill` (inside the container) restores the latest replica to a temporary file and runs `deploy/check-db.mjs` on it: integrity check, foreign key check, and the latest migration applied.
