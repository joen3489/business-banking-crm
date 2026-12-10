#!/bin/sh
# Restore drill: check a backup and exit non-zero on any problem.
#   sh deploy/restore-drill.sh /path/to/workspace-YYYYMMDD-HHMMSS.db   a local backup copy (npm run backup)
#   sh deploy/restore-drill.sh                                          the latest Litestream replica
# The replica form needs the LITESTREAM_* variables and litestream on PATH.
# Optional: LITESTREAM_CONFIG (default /etc/litestream.yml, else deploy/litestream.yml); LITESTREAM_DB (default /data/workspace.db, must match the config).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
OUT="$WORK/restored.db"

if [ "$#" -ge 1 ]; then
  # Work on a copy so the check never touches the backup itself.
  [ -s "$1" ] || { echo "restore drill: $1 is missing or empty" >&2; exit 1; }
  echo "checking a copy of $1"
  cp "$1" "$OUT"
else
  CONFIG=${LITESTREAM_CONFIG:-/etc/litestream.yml}
  [ -f "$CONFIG" ] || CONFIG="$HERE/litestream.yml"
  for name in LITESTREAM_BUCKET LITESTREAM_ENDPOINT LITESTREAM_ACCESS_KEY_ID LITESTREAM_SECRET_ACCESS_KEY; do
    eval "value=\${$name:-}"
    if [ -z "$value" ]; then
      echo "restore drill: $name is not set (or pass a backup file as the first argument)" >&2
      exit 1
    fi
  done
  # litestream.yml reads ${LITESTREAM_PATH}; apply the same default as the entrypoint.
  export LITESTREAM_PATH="${LITESTREAM_PATH:-workspace}"
  DB=${LITESTREAM_DB:-/data/workspace.db}
  echo "restoring latest replica to $OUT"
  litestream restore -config "$CONFIG" -o "$OUT" "$DB"
  [ -s "$OUT" ] || { echo "restore drill: restored file is missing or empty" >&2; exit 1; }
fi

node "$HERE/check-db.mjs" "$OUT"
echo "restore drill passed"
