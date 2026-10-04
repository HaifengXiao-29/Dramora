#!/usr/bin/env bash
# Applies all migrations to a throwaway local PostgreSQL cluster and runs the
# database test suites (RLS, schema-wide privilege invariants, credits,
# billing, analyzer, stories, episodes, analytics, rate limits, hardening,
# billing mode, ops, anonymous sessions, and the concurrency tests). Every
# suite is required. Requires PostgreSQL client/server binaries (initdb,
# pg_ctl, psql) on PATH — e.g. `brew install postgresql@17` (production runs
# PostgreSQL 17). No Docker required; `npm run test:db:docker` runs the same
# script in postgres:17.
#
# Usage: npm run test:db
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${TEST_DB_PORT:-54329}"
# Homebrew PostgreSQL on macOS refuses to start without a valid locale.
export LC_ALL=C

# Use the first PostgreSQL install whose initdb actually runs: $PG_BIN, then
# PATH, then Homebrew kegs (a broken/partial install may shadow a good one).
works() { { "$1" --version; } >/dev/null 2>&1; }
if ! works "${PG_BIN:+$PG_BIN/}initdb" 2>/dev/null; then
  for dir in /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin; do
    if [ -x "$dir/initdb" ] && works "$dir/initdb" 2>/dev/null; then
      PG_BIN="$dir"
      break
    fi
  done
fi
if [ -n "${PG_BIN:-}" ]; then
  export PATH="$PG_BIN:$PATH"
fi

for bin in initdb pg_ctl psql; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "error: '$bin' not found. Install PostgreSQL to run database tests." >&2
    exit 1
  fi
done

# Short path: Unix socket paths are limited to ~100 characters on macOS.
TMP="$(mktemp -d /tmp/dramora-db.XXXXXX)"
cleanup() {
  pg_ctl -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

initdb -D "$TMP/data" -U postgres --auth=trust --encoding=UTF8 >/dev/null
if ! pg_ctl -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" \
  -l "$TMP/pg.log" -w start >/dev/null; then
  cat "$TMP/pg.log" >&2
  exit 1
fi

PSQL=(psql -X -q -v ON_ERROR_STOP=1 -h "$TMP" -p "$PORT" -U postgres -d postgres)

"${PSQL[@]}" -f "$ROOT/scripts/db/auth-stub.sql" >/dev/null

for migration in "$ROOT"/supabase/migrations/*.sql; do
  echo "Applying $(basename "$migration")"
  "${PSQL[@]}" -f "$migration" >/dev/null
done

# Every suite is required: a missing file fails the run (never skipped).
run_suite() {
  if [ ! -f "$2" ]; then
    echo "error: test suite $2 not found" >&2
    exit 1
  fi
  echo "$1"
  "${PSQL[@]}" -f "$2" 2>&1 | sed -e 's/^psql:[^ ]* NOTICE:  /  /'
}

run_suite "Running RLS tests" "$ROOT/scripts/db/rls-test.sql"
run_suite "Running privilege invariant tests" "$ROOT/scripts/db/privileges-test.sql"
run_suite "Running credit tests" "$ROOT/scripts/db/credits-test.sql"
run_suite "Running billing tests" "$ROOT/scripts/db/billing-test.sql"
run_suite "Running analyzer tests" "$ROOT/scripts/db/analyzer-test.sql"
run_suite "Running story tests" "$ROOT/scripts/db/stories-test.sql"
run_suite "Running episode tests" "$ROOT/scripts/db/episodes-test.sql"
run_suite "Running analytics tests" "$ROOT/scripts/db/analytics-test.sql"
run_suite "Running rate limit tests" "$ROOT/scripts/db/rate-limits-test.sql"
run_suite "Running hardening tests" "$ROOT/scripts/db/hardening-test.sql"
run_suite "Running billing mode tests" "$ROOT/scripts/db/billing-mode-test.sql"
run_suite "Running ops tests" "$ROOT/scripts/db/ops-test.sql"
run_suite "Running anonymous session tests" "$ROOT/scripts/db/anonymous-test.sql"

echo "Running credit concurrency tests"
PSQL_ARGS="${PSQL[*]}" bash "$ROOT/scripts/db/credits-concurrency.sh"

echo "Running billing concurrency tests"
PSQL_ARGS="${PSQL[*]}" bash "$ROOT/scripts/db/billing-concurrency.sh"

echo "Running per-user cap concurrency tests"
PSQL_ARGS="${PSQL[*]}" bash "$ROOT/scripts/db/hardening-concurrency.sh"

echo "All database tests passed."
