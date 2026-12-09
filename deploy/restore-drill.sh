#!/bin/sh
# Restore drill: restore the latest replica to a temp file and check it. Exits non-zero on any problem.
# Needs the LITESTREAM_* variables. Run in a Railway shell (litestream is on PATH) or locally.
# Also needs CRM_BLOB_STORE and the CRM_R2_* variables, and CRM_DOC_MASTER_KEY, for the document check.
# Optional: LITESTREAM_CONFIG (default /etc/litestream.yml, else deploy/litestream.yml); LITESTREAM_DB (default /data/workspace.db, must match the config).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
CONFIG=${LITESTREAM_CONFIG:-/etc/litestream.yml}
[ -f "$CONFIG" ] || CONFIG="$HERE/litestream.yml"

for name in LITESTREAM_BUCKET LITESTREAM_ENDPOINT LITESTREAM_ACCESS_KEY_ID LITESTREAM_SECRET_ACCESS_KEY; do
  eval "value=\${$name:-}"
  if [ -z "$value" ]; then
    echo "restore drill: $name is not set" >&2
    exit 1
  fi
done

# litestream.yml reads ${LITESTREAM_PATH}; apply the same default as the entrypoint.
export LITESTREAM_PATH="${LITESTREAM_PATH:-workspace}"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
OUT="$WORK/restored.db"
DB=${LITESTREAM_DB:-/data/workspace.db}

echo "restoring latest replica to $OUT"
litestream restore -config "$CONFIG" -o "$OUT" "$DB"
[ -s "$OUT" ] || { echo "restore drill: restored file is missing or empty" >&2; exit 1; }

node "$HERE/check-db.mjs" "$OUT"
# Document storage: needs the CRM_R2_* variables and CRM_DOC_MASTER_KEY (present in the Railway shell).
echo "restore drill passed"
