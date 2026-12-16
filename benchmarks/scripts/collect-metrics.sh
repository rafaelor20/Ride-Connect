#!/usr/bin/env bash
# Collects container CPU/memory, host CPU/memory, and PostgreSQL active connections/table stats
# Usage: ./benchmarks/scripts/collect-metrics.sh <output_file> <duration_seconds> [interval_seconds]

set -euo pipefail

OUT_FILE="${1:-/tmp/metrics.log}"
DURATION="${2:-30}"
INTERVAL="${3:-2}"

END_TIME=$(( $(date +%s) + DURATION ))

{
  echo "=== METRICS COLLECTION START: $(date -Iseconds) ==="
  echo "Host CPU cores: $(nproc)"
  echo "Host Memory:"
  free -m
  echo ""
} > "$OUT_FILE"

while [ "$(date +%s)" -lt "$END_TIME" ]; do
  TS=$(date -Iseconds)
  {
    echo "--- SAMPLE $TS ---"
    echo "[HOST_LOAD] $(cat /proc/loadavg)"
    echo "[DOCKER_STATS]"
    docker stats --no-stream --format "{{.Name}}\tCPU={{.CPUPerc}}\tMEM={{.MemUsage}}\tMEM_PCT={{.MemPerc}}\tNET={{.NetIO}}\tPIDS={{.PIDs}}" \
      $(docker ps --format '{{.Names}}' | grep -E 'ride_connect|k6' || true) 2>/dev/null || true
    echo "[PG_ACTIVITY]"
    docker exec ride_connect_db psql -U postgres -d ride-connect -At -c \
      "SELECT state, count(*) FROM pg_stat_activity WHERE datname = 'ride-connect' GROUP BY state ORDER BY state;" 2>/dev/null || true
  } >> "$OUT_FILE"
  sleep "$INTERVAL"
done

{
  echo ""
  echo "=== FINAL PG_STAT_USER_TABLES ==="
  docker exec ride_connect_db psql -U postgres -d ride-connect -c \
    "SELECT relname, n_live_tup, seq_scan, seq_tup_read, idx_scan, idx_tup_fetch FROM pg_stat_user_tables ORDER BY seq_tup_read DESC;" 2>/dev/null || true
  echo "=== FINAL PG_STAT_DATABASE ==="
  docker exec ride_connect_db psql -U postgres -d ride-connect -c \
    "SELECT numbackends, xact_commit, xact_rollback, blks_read, blks_hit, tup_returned, tup_fetched, tup_inserted FROM pg_stat_database WHERE datname = 'ride-connect';" 2>/dev/null || true
  echo "=== METRICS COLLECTION END: $(date -Iseconds) ==="
} >> "$OUT_FILE"
