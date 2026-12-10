#!/bin/sh
# Polls /healthz once. Run every minute by crm-health.timer. Logs every failure to syslog and runs
# an alert command after several failures in a row (once per outage), and again on recovery.
#   CRM_HEALTH_URL            default http://127.0.0.1:4410/healthz
#   CRM_HEALTH_FAILURES       failures in a row before alerting, default 3
#   CRM_HEALTH_ALERT_COMMAND  run with sh -c; the text is in $CRM_HEALTH_MESSAGE. For example:
#                             'printf "%s\n" "$CRM_HEALTH_MESSAGE" | mail -s "CRM health" it@example.org'
#   CRM_HEALTH_STATE_DIR      where the failure count lives, default /var/tmp
# Exits 0 when healthy and 1 when not, so a plain cron job or systemd shows the failure too.
set -u

URL=${CRM_HEALTH_URL:-http://127.0.0.1:4410/healthz}
LIMIT=${CRM_HEALTH_FAILURES:-3}
STATE="${CRM_HEALTH_STATE_DIR:-/var/tmp}/crm-health.failures"

say() {
  logger -t crm-health "$1" 2>/dev/null || echo "crm-health: $1" >&2
}

alert() {
  CRM_HEALTH_MESSAGE="$1"
  export CRM_HEALTH_MESSAGE
  say "$1"
  if [ -n "${CRM_HEALTH_ALERT_COMMAND:-}" ]; then
    sh -c "$CRM_HEALTH_ALERT_COMMAND" || say "the alert command failed"
  fi
}

previous=$(cat "$STATE" 2>/dev/null || echo 0)

# -f: an HTTP error status (the app answers 503 when unhealthy) fails the command.
if reply=$(curl -fsS --max-time 10 "$URL" 2>&1) && printf '%s' "$reply" | grep -q '"ok":true'; then
  if [ "$previous" -ge "$LIMIT" ]; then
    alert "CRM is healthy again at $URL"
  fi
  echo 0 >"$STATE"
  exit 0
fi

count=$((previous + 1))
echo "$count" >"$STATE"
say "health check failed ($count in a row): $reply"
if [ "$count" -eq "$LIMIT" ]; then
  alert "CRM health check failed $count times in a row at $URL: $reply"
fi
exit 1
