#!/bin/sh
# Litestream to Azure Blob for the Docker install (docker-compose.yml, profile "azure").
#   litestream-sidecar.sh restore    one-shot, before the CRM starts: restores the database from the
#                                    replica only when the volume has none, and only if the replica
#                                    holds a backup. Any other failure stops it, so the CRM never
#                                    starts on an empty database while a backup exists.
#   litestream-sidecar.sh replicate  streams every change to the replica until stopped.
# The config is deploy/litestream-azure.yml.example, mounted as /etc/litestream.yml. It names the
# database /var/lib/crm/workspace.db, which is the same volume the CRM sees as /data.
set -eu

CONFIG=${LITESTREAM_CONFIG:-/etc/litestream.yml}
DB=${LITESTREAM_DB:-/var/lib/crm/workspace.db}
RUN_AS=${CRM_RUN_AS:-node}

case "${1:-}" in
  restore)
    echo "restoring $DB from the Azure replica unless it exists" >&2
    litestream restore -config "$CONFIG" -if-db-not-exists -if-replica-exists "$DB"
    # Runs as root so it can write the new volume; the CRM runs as the node user.
    if [ "$(id -u)" = "0" ] && [ -d "$(dirname "$DB")" ]; then
      chown -R "$RUN_AS:$RUN_AS" "$(dirname "$DB")"
    fi
    ;;
  replicate)
    exec litestream replicate -config "$CONFIG"
    ;;
  *)
    echo "usage: litestream-sidecar.sh restore|replicate" >&2
    exit 2
    ;;
esac
