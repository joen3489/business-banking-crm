#!/bin/sh
# Nightly local backup: an online copy of the database, checked, with 14 daily and 8 weekly copies kept.
#   sh deploy/backup.sh /mnt/crm-backups
# The directory may also come from CRM_BACKUP_DIR. CRM_DB_PATH names the live database
# (default /var/lib/crm/workspace.db, the path the systemd unit uses). Run it as the CRM user
# (see docs/self-hosting.md). Exits non-zero, and prints why, on any problem.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
APP=$(dirname "$HERE")
DIR=${1:-${CRM_BACKUP_DIR:-}}
if [ -z "$DIR" ]; then
  echo "backup: give a backup directory, or set CRM_BACKUP_DIR" >&2
  exit 2
fi
export CRM_DB_PATH="${CRM_DB_PATH:-/var/lib/crm/workspace.db}"
if [ ! -s "$CRM_DB_PATH" ]; then
  echo "backup: no database at $CRM_DB_PATH" >&2
  exit 1
fi
cd "$APP"
exec node src/ops/backup-cli.ts "$DIR"
