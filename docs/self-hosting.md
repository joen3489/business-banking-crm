# Self-hosting guide

This guide takes IT from an empty virtual machine (VM) to a running CRM with sign-in, backups and monitoring. Each step can be pasted as written; replace `crm.example.org` and the other example values with your own. Every variable is described in [deploy.md](deploy.md). The files named below are in the `deploy/` folder.

There are two ways to run it. Pick one:

- Path A, Docker: one container built from `deploy/Dockerfile`, started with `deploy/docker-compose.yml`.
- Path B, plain Node as a service: Node 24 and systemd on Linux, or a service on Windows Server.

| Install | Status |
| --- | --- |
| Docker (path A) | The standard install; its Azure Litestream sidecar has been checked with `docker compose config` and a stand-in Litestream in tests, not against a real Azure container. |
| Linux with systemd (path B) | Supported. |
| Windows Server with NSSM and IIS (path B) | **Untested.** Follow the checklist in section 3; nothing in it has been run against a real Windows Server. |

## 1. Size and prerequisites

For a team of 25 bankers: 2 vCPU, 4 GB RAM and 20 GB of disk. The database is one SQLite file; it stays small (hundreds of MB at most) and the disk is mostly for backup copies. One instance only: the CRM must never run twice against the same database file.

You need:

- A Linux VM (Ubuntu 24.04 or Debian 12 is assumed below) or Windows Server 2022, with a fixed internal address.
- A DNS name for the CRM, for example `crm.example.org`, and a TLS certificate for it from the credit union's certificate authority.
- The credit union's reverse proxy (IIS with Application Request Routing, or nginx) to terminate TLS. The CRM itself speaks plain http and listens only on the VM.
- Outbound https from the VM to `login.microsoftonline.com` and `graph.microsoft.com`. Nothing needs to reach the VM from the internet; staff reach it over the internal network or VPN.
- An Entra administrator to create the app registration (section 6).
- A file share or second disk for backups (section 8).
- Path A: Docker Engine 26 or later with the Compose plugin. Path B: Node 24 (`node --version` must print `v24` or higher) and git.

## 2. Install, path A: Docker

```sh
git clone <the repository's address> business-banking-crm
cd business-banking-crm
cp deploy/crm.env.example deploy/crm.env
openssl rand -base64 32
```

Edit `deploy/crm.env` (section 5): set the origin, tenant, client id and secret, staff domains, and paste the `openssl` output as `CRM_MAIL_KEY`. The compose file sets the host and port itself. To use local backups instead of Litestream (section 8), add this line, then start:

```sh
echo 'LITESTREAM_DISABLED=1' >> deploy/crm.env
chmod 600 deploy/crm.env
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps
```

The build runs the full test suite and fails if anything is wrong. `ps` should show `healthy` within a minute. The database lives in the Docker volume `crm-data`; backups go to the `backups` folder next to the checkout (edit the second `volumes:` line of the compose file to point at your file share's mount point instead). The container listens only on `127.0.0.1:4410`, so the reverse proxy must run on the same machine; to proxy from another machine, change the `ports:` line to the VM's internal address, never to a public one.

## 3. Install, path B: Node as a service

### Linux (systemd)

```sh
sudo useradd --system --home /var/lib/crm --shell /usr/sbin/nologin crm
sudo install -d -o crm -g crm -m 700 /var/lib/crm
sudo install -d -o root -g crm -m 750 /etc/crm
sudo git clone <the repository's address> /opt/crm-src
sudo ln -s /opt/crm-src/crm /opt/crm
cd /opt/crm && sudo npm ci --omit=dev
sudo cp deploy/crm.env.example /etc/crm/crm.env
sudo chown root:crm /etc/crm/crm.env && sudo chmod 640 /etc/crm/crm.env
openssl rand -base64 32
```

Edit `/etc/crm/crm.env` (section 5). `CRM_HOST=127.0.0.1` suits a reverse proxy on the same VM; use the VM's internal address if the proxy is elsewhere. Then:

```sh
sudo cp deploy/crm.service /etc/systemd/system/crm.service
sudo systemctl daemon-reload
sudo systemctl enable --now crm
systemctl status crm
curl -s http://127.0.0.1:4410/healthz
```

`healthz` should answer 200 with `"ok":true` (on the server itself the reply also names the database, migrations, last mail sync and version; from anywhere else it is `{"ok":true}` only; see section 10). If the service stops at once, `journalctl -u crm -n 50` says why; a missing or malformed setting is named in the message. The unit file assumes Node at `/usr/bin/node`; check with `command -v node` and edit `ExecStart` if it differs. Logs go to the journal: `journalctl -u crm -f`.

### Windows Server (untested)

This section has not been run on a real Windows Server. Work through it as a checklist, tick each line, and report any step that fails so the guide can be corrected before go-live.

- [ ] Install Node 24 (the .msi from nodejs.org) and git. `node --version` prints `v24` or higher.
- [ ] In an administrator PowerShell, fetch the code and its packages:

```powershell
git clone <the repository's address> C:\crm-src
cd C:\crm-src\crm
npm ci --omit=dev
New-Item -ItemType Directory C:\crm-data
```

- [ ] Install NSSM (nssm.cc), which restarts the CRM on failure, and create the service:

```powershell
nssm install CRM "C:\Program Files\nodejs\node.exe" src/server.ts
nssm set CRM AppDirectory C:\crm-src\crm
nssm set CRM AppEnvironmentExtra NODE_ENV=production CRM_AUTH_MODE=entra CRM_HOST=127.0.0.1 CRM_DB_PATH=C:\crm-data\workspace.db CRM_PUBLIC_ORIGIN=https://crm.example.org CRM_STAFF_EMAIL_DOMAINS=example.org ENTRA_TENANT_ID=<tenant id> ENTRA_CLIENT_ID=<client id> ENTRA_CLIENT_SECRET=<secret> CRM_MAIL_KEY=<key>
nssm set CRM AppStdout C:\crm-data\crm.log
nssm set CRM AppStderr C:\crm-data\crm.log
nssm set CRM AppRotateFiles 1
nssm set CRM AppStopMethodConsole 20000
```

- [ ] Add any other variable from `deploy/crm.env.example` to `AppEnvironmentExtra` the same way.
- [ ] Restrict `C:\crm-data` to the service account and administrators, because the NSSM settings hold the secrets.
- [ ] `nssm start CRM`, then `Invoke-RestMethod http://127.0.0.1:4410/healthz` returns `ok` true.
- [ ] Reboot the server and check the service came back by itself.
- [ ] Set up the IIS reverse proxy (section 4) and open `https://crm.example.org/healthz` from a staff PC.
- [ ] Schedule backups with Task Scheduler: Action `node.exe`, arguments `src/ops/backup-cli.ts C:\crm-backups` (the Node command in section 8), start in `C:\crm-src\crm`, with `CRM_DB_PATH` set as a machine environment variable. Windows has no `sh`, so the `.sh` scripts in `deploy/` do not run there.
- [ ] Schedule the health poll (section 10) in Task Scheduler.
- [ ] Run the restore drill (section 8) once.

Without NSSM, a scheduled task also works: Action `node.exe`, arguments `src/server.ts`, start in `C:\crm-src\crm`, run whether or not a user is logged on, restart every minute on failure, with the variables set as machine environment variables.

## 4. TLS and the reverse proxy

Whether the CRM is "on https" is decided by `CRM_PUBLIC_ORIGIN`: cookies are `Secure` (and the session cookie is named `__Host-crm_session`) when that origin is https, the sign-in redirect address is built from it, and every POST must carry an `Origin` header equal to it. A request with `X-Forwarded-Proto: https` also gets `Secure` cookies (this is how the hosted demo, which has no origin, gets them). The CRM reads `X-Forwarded-For` only when the connection comes from a loopback or private address, and then only its last entry, which the proxy added: that is the client address used to bound sign-ins in flight per client and written on sign-in audit rows. What the proxy must do:

- Serve `CRM_PUBLIC_ORIGIN` over https and forward everything to the CRM's address and port, unchanged.
- Set `X-Forwarded-For` to the client's address (nginx: the example sets it; IIS ARR: keep "Preserve client IP in the following header: X-Forwarded-For" ticked in Server Proxy Settings). Without it every staff request looks like the proxy's own, which also gives outside callers the full `/healthz` report.
- Pass the `Origin` header and the cookies through untouched.
- Not cache responses.

For a plain-http origin the CRM refuses to start unless the host is `localhost`, `127.0.0.1` or `[::1]`.

nginx: copy `deploy/nginx.conf.example` to `/etc/nginx/conf.d/crm.conf`, change the name and certificate paths, then `sudo nginx -t && sudo systemctl reload nginx`.

IIS with Application Request Routing (untested; see the Windows checklist in section 3): install the URL Rewrite and ARR modules; in ARR "Server Proxy Settings" tick Enable proxy; create an https site `crm.example.org` with your certificate and an inbound rule in its `web.config`:

```xml
<configuration>
  <system.webServer>
    <rewrite>
      <rules>
        <rule name="crm" stopProcessing="true">
          <match url="(.*)" />
          <action type="Rewrite" url="http://127.0.0.1:4410/{R:1}" />
        </rule>
      </rules>
    </rewrite>
    <security>
      <requestFiltering>
        <requestLimits maxAllowedContentLength="20971520" />
      </requestFiltering>
    </security>
  </system.webServer>
</configuration>
```

Check from a staff PC: `https://crm.example.org/healthz` must answer 200 with a trusted certificate.

## 5. Settings

Every variable, required or optional, is in [deploy.md](deploy.md); `deploy/crm.env.example` lists them with placeholders and no secrets. The ones that must be right before the first start:

| Variable | Value |
| --- | --- |
| `CRM_PUBLIC_ORIGIN` | The https address staff type, no trailing slash. |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | From section 6. |
| `CRM_MAIL_KEY` | `openssl rand -base64 32`. Keep a copy somewhere safe; if it is lost, every banker reconnects Outlook. |
| `CRM_STAFF_EMAIL_DOMAINS` | Your email domains, comma separated. |
| `CRM_DB_PATH` | Where the database file lives (`/var/lib/crm/workspace.db` on Linux, set by the image under Docker). |

The feature variables `CRM_MAIL_SYNC`, `CRM_MS_FILES`, `CRM_MS_CALENDAR` and `CRM_MS_SEND` all start at `0` (off). Leave them off until section 6 says the matching permission is approved. Restart the service after changing any variable.

### Optional: reading text from business card photos

Bankers can paste a card's text, or attach a photo. To fill the text from the photo, IT installs Tesseract on the server and sets `CRM_OCR=1`. Nothing is bundled and no cloud service is used.

- Debian or Ubuntu: `sudo apt-get install -y tesseract-ocr`. The Docker image does not include it; add the same line to a derived image.
- Windows: install the Tesseract installer from the UB Mannheim builds, then either add its folder to `PATH` or set `CRM_OCR_COMMAND` to the full path of `tesseract.exe`.
- Restart the service. The startup log says "Card photo text reading is on, using ..." or that the program was not found, and `/healthz` stays green either way. If the program is missing or fails, bankers see a message and paste the text instead.

Saving the photo itself needs OneDrive files on (`CRM_MS_FILES=1`) and information security's approval to store card photos in staff OneDrives. Photos wait on the server for up to an hour, in `CRM_CARD_PHOTOS_DIR` (default beside the database), and are deleted after the save; each person keeps at most five waiting. At most two Tesseract runs happen at once; further photos ask the banker to paste the text.

## 6. Register the app in Entra

An Entra administrator does this once, in the Microsoft Entra admin center (entra.microsoft.com).

1. Identity, Applications, App registrations, New registration. Name: `Business Banking CRM`. Supported account types: "Accounts in this organizational directory only" (single tenant). Redirect URI: platform Web, `https://crm.example.org/auth/callback`. Register.
2. On the Overview page copy "Directory (tenant) ID" into `ENTRA_TENANT_ID` and "Application (client) ID" into `ENTRA_CLIENT_ID`.
3. Authentication: under Web add a second redirect URI, `https://crm.example.org/me/outlook/callback`. Leave both implicit grant boxes unticked. Save.
4. Certificates and secrets, New client secret, 24 months. Copy the Value (not the Secret ID) into `ENTRA_CLIENT_SECRET`. Put the expiry date in the team's calendar: sign-in stops the day the secret expires. To rotate, add a new secret, update the setting, restart, then delete the old secret.
5. Branding and properties: Home page URL is `https://crm.example.org`. The CRM then appears in the Microsoft 365 app launcher.
6. App roles, Create app role, four times. Allowed member types: Users/Groups. Enabled.

   | Display name | Value |
   | --- | --- |
   | CRM Admin | `CRM.Admin` |
   | CRM Manager | `CRM.Manager` |
   | CRM Banker | `CRM.Banker` |
   | CRM Analyst | `CRM.Analyst` |

   The Value must match exactly, including case. The highest role wins when a person has several.
7. Enterprise applications, Business Banking CRM, Properties: set "Assignment required?" to Yes and save. Unassigned accounts then cannot sign in at all.
8. Enterprise applications, Business Banking CRM, Users and groups, Add user/group: assign an Entra group (or people) to each role. Group membership then drives CRM roles; a change takes effect at the person's next sign-in. Assign at least one person to `CRM.Admin` before the first start.
9. Conditional Access: add a policy that requires multi-factor authentication for this application.
10. API permissions, Add a permission, Microsoft Graph, Delegated permissions. Add the permissions in the table, then "Grant admin consent for <tenant>" so staff are not asked individually. Add only what you intend to turn on.

| Delegated permission | Needed for | Turned on by | Until then |
| --- | --- | --- | --- |
| `User.Read` | Sign-in and connecting Outlook (always) | always on | not applicable |
| `Mail.Read` | Logging email on timelines (Outlook connection) | `CRM_MAIL_SYNC=1` | Off |
| `Files.ReadWrite` | OneDrive folders on deals, companies and contacts | `CRM_MS_FILES=1` | Off |
| `Sites.Selected` (or `Files.ReadWrite.All`) | The shared team library in SharePoint | `CRM_MS_LIBRARY=1` (`CRM_MS_LIBRARY_SCOPE` to change the permission) | Off |
| `Calendars.Read` | Meetings on timelines and Today | `CRM_MS_CALENDAR=1` | Off |
| `Mail.Send` | Sending email from a record | `CRM_MS_SEND=1` | Off |

Each feature is off until security approves its permission: adding the permission in Entra does nothing by itself, and setting the variable without the permission makes the banker's Outlook consent fail. Turn a feature on by approving the permission in Entra, setting the variable to `1`, restarting, and asking bankers to reconnect Outlook from their Outlook page (their consent then includes the new permission). The CRM requests exactly these scopes, plus `openid profile offline_access`, and only for connected bankers. See [mail.md](mail.md), [files.md](files.md), [calendar.md](calendar.md) and [email.md](email.md).

## 7. First start and first admin

1. Start the service (section 2 or 3) and check `/healthz` on the VM.
2. Open `https://crm.example.org` from a staff PC. You are sent to Microsoft sign-in and back.
3. The first person to sign in who was assigned `CRM.Admin` becomes an admin automatically: there is no separate setup step and no default password. People assigned other roles get those roles at their first sign-in. Someone not assigned a role sees "Your account has not been given access to the CRM" (or is refused by Entra when assignment is required).
4. As admin, open Admin, Users to see everyone who has signed in, and Admin, Branches to add branches. Roles are changed in Entra, not in the CRM.
5. Import data with `npm run import` (see [import.md](import.md)), reading files from a path you give; real data never goes into Git.

A sign-in that fails with a redirect URI error means step 1 or 3 of section 6 does not match `CRM_PUBLIC_ORIGIN` exactly.

## 8. Backups

The database is the only state to protect (plus `CRM_MAIL_KEY` and the secrets in your settings file, which are not in the database; keep them in the credit union's password vault). Two options; use at least one, and run the restore drill monthly.

### Local nightly backup (no cloud)

`npm run backup -- <folder>` copies the live database with SQLite's online backup, so the CRM keeps running. It checks the copy with `PRAGMA integrity_check` and `foreign_key_check` before keeping it, deletes a copy that fails, and exits non-zero so the scheduler reports the failure. Copies are named `workspace-YYYYMMDD-HHMMSS.db` (UTC). After each run it keeps the newest copy of each of the last 14 days and the newest copy of each of the last 8 weeks (weeks start on Monday) and deletes the rest; files with other names in the folder are never touched. Point the folder at a file share that is not on the CRM's own disk.

Linux with systemd (set `CRM_BACKUP_DIR=/mnt/crm-backups` in `/etc/crm/crm.env`, and edit `RequiresMountsFor` in the service file if the mount point differs):

```sh
sudo install -d -o crm -g crm -m 700 /mnt/crm-backups
sudo cp /opt/crm/deploy/crm-backup.service /opt/crm/deploy/crm-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now crm-backup.timer
sudo systemctl start crm-backup.service
journalctl -u crm-backup -n 20
ls -l /mnt/crm-backups
```

The timer runs at 02:15 every night. An unmounted share makes the run fail rather than fill the local disk. Alert on a failed `crm-backup.service` (`systemctl is-failed crm-backup.service`).

Docker: the compose file mounts `/backups` in the container. Run it nightly from the host's cron (`crontab -e`):

```sh
15 2 * * * docker compose -f /path/to/crm/deploy/docker-compose.yml exec -T crm sh deploy/backup.sh /backups
```

Windows (administrator PowerShell, from the CRM folder; the task runs as SYSTEM, so give the backup share's NTFS permissions to it, or use a service account):

```powershell
$action = New-ScheduledTaskAction -Execute "C:\Program Files\nodejs\node.exe" -Argument "src/ops/backup-cli.ts D:\crm-backups" -WorkingDirectory C:\crm-src\crm
$trigger = New-ScheduledTaskTrigger -Daily -At 2:15am
Register-ScheduledTask -TaskName "CRM backup" -Action $action -Trigger $trigger -User SYSTEM -RunLevel Highest
```

Set `CRM_DB_PATH` as a machine environment variable so the task finds the database.

### Restore drill (monthly)

Check the newest copy without touching the live database:

```sh
cd /opt/crm
sh deploy/restore-drill.sh /mnt/crm-backups/workspace-20260101-021500.db
```

It works on a temporary copy and prints `integrity_check: ok`, `foreign_key_check: ok`, the schema version and row counts for the main tables, and ends with `restore drill passed`; any problem exits non-zero. Under Docker, run it in the container with the file under `/backups`: `docker compose -f deploy/docker-compose.yml exec crm sh deploy/restore-drill.sh /backups/<file>`.

### Restoring after a failure

```sh
sudo systemctl stop crm
sudo -u crm cp /var/lib/crm/workspace.db /var/lib/crm/workspace.db.broken
sudo -u crm rm -f /var/lib/crm/workspace.db-wal /var/lib/crm/workspace.db-shm
sudo -u crm cp /mnt/crm-backups/workspace-20260101-021500.db /var/lib/crm/workspace.db
sudo systemctl start crm
curl -s http://127.0.0.1:4410/healthz
```

Everything entered after that copy was taken is lost; the nightly copy bounds the loss to a day. Under Docker, stop with `docker compose ... stop crm`, then copy the file into the volume with `docker run --rm -v crm_crm-data:/data -v /path/to/backups:/backups alpine cp /backups/<file> /data/workspace.db` (the volume's real name is shown by `docker volume ls`), remove `workspace.db-wal` and `workspace.db-shm` from the volume the same way, and start again. A restored copy from an older release is upgraded by the migrations at start.

### Alternative: Litestream to Azure Blob

Litestream streams every change to cloud storage, so a loss is seconds rather than a day. Use it if the credit union approves Azure storage for member data. For the Node install on Linux: install the Litestream release (0.5.17 or later) from github.com/benbjohnson/litestream, create a storage account and a private container, copy `deploy/litestream-azure.yml.example` to `/etc/litestream.yml`, and put `LITESTREAM_AZURE_ACCOUNT_NAME`, `LITESTREAM_AZURE_ACCOUNT_KEY` and `LITESTREAM_AZURE_CONTAINER` in `/etc/crm/crm.env`. Run it as a second service next to `crm`, with the same `User=crm`, `EnvironmentFile=/etc/crm/crm.env` and `ReadWritePaths=/var/lib/crm` as `crm.service`, and `ExecStart=/usr/local/bin/litestream replicate -config /etc/litestream.yml`. Restore the latest state into an empty folder with `litestream restore -config /etc/litestream.yml -o /tmp/restored.db /var/lib/crm/workspace.db`, then check it with `sh deploy/restore-drill.sh /tmp/restored.db`. Under Docker, the compose file has an optional `azure` profile with two extra services built from the same image: `litestream-restore` runs once before the CRM and restores the latest replica into the `crm-data` volume only when the volume has no database (and only when the replica holds a backup; any other failure stops the start), and `litestream` then streams every change. Both mount `deploy/litestream-azure.yml.example` as their config. Put the three `LITESTREAM_AZURE_*` values and `LITESTREAM_DISABLED=1` (the image's own S3 replication stays off) in `deploy/crm.env`, then start with `docker compose -f deploy/docker-compose.yml --profile azure up -d --build`. To rebuild a lost machine, start the same command on the new one with the same `crm.env`: the empty volume is filled from Azure before the CRM opens. Check with `docker compose -f deploy/docker-compose.yml --profile azure logs litestream-restore litestream`. Use `--profile azure` on every later `up` and `down` too, or the sidecar stops. The image's built-in replication takes S3-compatible storage (`LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT` and the key variables in [deploy.md](deploy.md)); without those, set `LITESTREAM_DISABLED=1` as in section 2. Local backups can run alongside Litestream.

### Encryption at rest

The database file, its Litestream replica and every backup copy hold the member directory, member and loan numbers, logged mail and the audit log in plain form; only mailbox refresh tokens are sealed (AES-256-GCM with `CRM_MAIL_KEY`). The CRM does not encrypt the file itself, so encryption at rest is a hosting requirement, not optional:

- The data disk (the volume holding `CRM_DB_PATH` and `data/`) is encrypted: BitLocker on Windows, LUKS or the cloud provider's disk encryption on Linux.
- The backup target is encrypted: an encrypted file share, or an Azure Storage account or bucket with encryption at rest. Its credential is scoped to that one container or share and kept with the service settings, not in the backups.
- Key custody: `CRM_MAIL_KEY`, `ENTRA_CLIENT_SECRET` and the disk and bucket keys are kept apart from the backups (a secrets vault or the service's protected settings file), and IT records who holds them.
- Rotating `CRM_MAIL_KEY`: generate a new key (`openssl rand -base64 32`), set it and restart. Refresh tokens sealed with the old key no longer open, so each connected banker's mailbox shows "Reconnect Outlook" and sync for that mailbox pauses until they click it once; nothing else is lost. Rotate when someone who held the key leaves, and at least yearly. Old backups still hold tokens sealed with the old key; they expire with Microsoft's refresh-token lifetime (90 days of no use), or revoke them in Entra (Users, Revoke sessions).

## 9. Upgrades

```sh
sudo systemctl stop crm
cd /opt/crm && sudo -u crm sh deploy/backup.sh /mnt/crm-backups
sudo git -C /opt/crm-src pull
sudo npm ci --omit=dev
sudo systemctl start crm
sleep 5; curl -s http://127.0.0.1:4410/healthz
```

Database migrations run automatically at start, in order, and each runs once. `/healthz` answering 200 with `"ok":true` means the service started, the database answers and every migration has run. Under Docker: take a backup (section 8), then `git pull`, then `docker compose -f deploy/docker-compose.yml up -d --build`; the build runs the tests, and the old container keeps running until the new image is built. To roll back, stop the service, restore the pre-upgrade backup (section 8), check out the previous version and start. Never run an older release against a database a newer one has migrated without restoring the backup first: the old release does not know the newer schema.

## 10. Monitoring

- Health: poll `https://crm.example.org/healthz` every minute from your monitoring tool. Through the proxy it answers `{"ok":true}` only. A check on the server itself (`curl -s http://127.0.0.1:4410/healthz`, `deploy/health-check.sh`) gets the full JSON: `ok`, `db` (the database answers), `migrations` (`applied`, `latest`, `pending`), `lastSyncAt` (the latest mailbox sync, or null), `mailSyncAgeSeconds` and `version`; watch `mailSyncAgeSeconds` from there. The status is 200 when `ok` is true and 503 when the database does not answer or a migration has not run.
- Linux monitor: `deploy/health-check.sh` curls `/healthz` once, logs each failure to the journal and, after three failures in a row (`CRM_HEALTH_FAILURES`), runs `CRM_HEALTH_ALERT_COMMAND` once, and again on recovery. Install it with `sudo cp deploy/crm-health.service deploy/crm-health.timer /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now crm-health.timer`. Set the alert command in `/etc/crm/crm.env`, for example `CRM_HEALTH_ALERT_COMMAND='printf "%s\n" "$CRM_HEALTH_MESSAGE" | mail -s "CRM health" it@example.org'`; it can be any command that sends mail or calls the team's chat webhook. Failures show in `journalctl -t crm-health`.
- Uptime Kuma: add an HTTP(s) monitor for `https://crm.example.org/healthz`, interval 60 seconds, accepted status 200-299; add a second "HTTP(s) - Json Query" check with query `ok` expecting `true` if you want the body checked too, and attach the notification channel IT already uses.
- Windows Task Scheduler (untested): a task that runs every minute with `powershell -NoProfile -Command "if ((Invoke-RestMethod https://crm.example.org/healthz).ok -ne $true) { exit 1 }"`, with the option "If the task fails, restart every 1 minute" and an email or event-log action on failure. `Invoke-RestMethod` throws on a 503, which also fails the task.
- Logs: the service writes one JSON line per request to standard output (journal, container log or the NSSM file): route pattern, status, milliseconds, user id and role; never query strings, bodies, emails or names. Ship them to the log collector with your usual agent. Requests over 500 ms and server errors have `"level":"warn"`.
- Alert on: `/healthz` not 200 for 3 minutes; the service restarting more than three times in an hour; `"level":"warn"` lines rising sharply, or any status 500; with `CRM_MAIL_SYNC=1`, `mailSyncAgeSeconds` above 900 (the sync runs every five minutes, so this means it is stuck or every connection is failing); the latest backup file older than 26 hours or the backup job failed; backup folder or data disk above 80 percent full; the Entra client secret within 30 days of expiry; the TLS certificate within 30 days of expiry.

### What the daily housekeeping deletes

Once a day, and at start, the CRM deletes on its own: command receipts past 7 days and skipped-mail counts past 14; Not-logged mail list rows past 14 days; Tableau rows stale for 30 days; enrichment data past each provider's retention; uploaded import files after 24 hours (or at a clean commit), batch reports and failed-row files after 7 days; record views past the days set on Settings, Access (none while the retention schedule keeps them until deleted by IT); and the stored text of logged mail past the retention schedule's period (none while it is "Keep until deleted by IT"). It never deletes the audit log, activities or notes: Settings, Access shows how many are past their period and the oldest date, and IT deletes them by hand in a maintenance window, after a backup, if the credit union's policy says so. See [audit](audit.md#retention).

## 11. Hosting decision checklist

Settle the hosting target before real member data goes in. Fill in one column per option and choose the one with no unacceptable "no".

| Question | Internal VM (this guide) | Azure App Service | Azure Container Apps |
| --- | --- | --- | --- |
| Data residency: where does the database file physically sit, and does policy allow it? | On the credit union's own hardware. | An Azure region; confirm it is allowed for member data. | An Azure region; confirm the same. |
| Can it hold one writer and a local disk? The CRM needs one instance and a persistent file system for SQLite. | Yes. | Only with a mounted Azure Files share, which SQLite handles poorly; needs a decision from the vendor review. | Same limit: Azure Files is the only persistent volume. |
| Backups: who runs them, where do copies go, who tests the restore? | IT, with section 8 and a monthly drill. | IT plus Azure storage; Litestream to Blob. | Same. |
| Who patches the operating system, Node and Docker? | IT, monthly. | Microsoft patches the platform; IT updates the app. | Microsoft patches the platform; IT updates the image. |
| Network: reachable only from the internal network or VPN? | Yes by default. | Needs private endpoints or access restrictions. | Needs an internal environment or restrictions. |
| Security review: already covers the platform? | Same review as other internal servers. | New platform review. | New platform review. |
| Monthly cost for 25 users | VM share and staff time. | App Service plan plus storage. | Container Apps plus storage. |
| Effort to stand up | A day, from this guide. | More: networking, storage, identity. | More: same. |

The CRM is built for one process on one disk. An internal VM matches that with the least change; choose an Azure option only if the credit union already runs production workloads there and the vendor review accepts SQLite on a mounted share. Record the decision, the date and the approver in the credit union's change record.
