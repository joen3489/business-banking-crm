#!/bin/sh
# Container entrypoint: restore from the replica if needed, then run the app under Litestream.
set -eu

CONFIG=${LITESTREAM_CONFIG:-/etc/litestream.yml}
# Must match the path in litestream.yml; overridable only so tests can run the script.
DB=${LITESTREAM_DB:-/data/workspace.db}
RUN_AS=${CRM_RUN_AS:-node}

# Railway mounts volumes owned by root. Fix ownership of /data, then drop to the non-root user.
if [ "$(id -u)" = "0" ] && [ -d /data ]; then
  chown -R "$RUN_AS:$RUN_AS" /data
  # Local backup folder (docker-compose.yml mounts it), if present.
  if [ -d /backups ]; then chown "$RUN_AS:$RUN_AS" /backups; fi
  exec setpriv --reuid="$RUN_AS" --regid="$RUN_AS" --init-groups sh "$0" "$@"
fi

if [ -n "${LITESTREAM_BUCKET:-}" ] && [ -n "${LITESTREAM_ENDPOINT:-}" ] &&
  [ -n "${LITESTREAM_ACCESS_KEY_ID:-}" ] && [ -n "${LITESTREAM_SECRET_ACCESS_KEY:-}" ]; then
  # litestream.yml reads ${LITESTREAM_PATH}; Litestream cannot apply a default itself.
  export LITESTREAM_PATH="${LITESTREAM_PATH:-workspace}"
  # Empty volume: pull the latest replica. -if-db-not-exists skips an existing database and
  # -if-replica-exists starts fresh while the replica holds no backup. Any other failure, or a
  # restore still running after LITESTREAM_RESTORE_TIMEOUT seconds, stops the container.
  echo "restoring ${LITESTREAM_BUCKET}/${LITESTREAM_PATH} into $DB unless it exists" >&2
  if ! timeout "${LITESTREAM_RESTORE_TIMEOUT:-50}" \
    litestream restore -config "$CONFIG" -if-db-not-exists -if-replica-exists "$DB"; then
    echo "refusing to start: restore from the replica failed or timed out" >&2
    exit 1
  fi
  exec litestream replicate -config "$CONFIG" -exec "node src/server.ts"
fi

if [ "${NODE_ENV:-}" = "production" ] && [ "${LITESTREAM_DISABLED:-}" != "1" ]; then
  echo "refusing to start: NODE_ENV=production but the Litestream variables are not all set" >&2
  echo "(LITESTREAM_BUCKET, LITESTREAM_ENDPOINT, LITESTREAM_ACCESS_KEY_ID, LITESTREAM_SECRET_ACCESS_KEY)." >&2
  echo "Production must not run without off-site backups. To rely on local backups (npm run backup)" >&2
  echo "instead, set LITESTREAM_DISABLED=1." >&2
  exit 1
fi

echo "Starting without Litestream replication (variables unset outside production, or LITESTREAM_DISABLED=1)." >&2
exec node src/server.ts
