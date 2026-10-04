#!/usr/bin/env bash
# Concurrent inserts at the per-user caps (projects 500, stories 1,000) must
# never end above the cap. Called by scripts/test-db.sh with PSQL_ARGS for
# the throwaway cluster; commits its own fixture users.
#
# Deterministic: a gate session holds a SHARE lock on the table while every
# insert starts, so all of them wait and then run at the same moment. A
# correct cap serializes them on its per-user lock (exactly one fits); a
# lock-free count would let several see "one slot left" and all insert.
set -euo pipefail

read -r -a PSQL <<< "$PSQL_ARGS"
q() { "${PSQL[@]}" -At -c "$1"; }
fail() { echo "  FAIL $1" >&2; exit 1; }

new_user() {
  q "insert into auth.users (email) values ('$1@concurrency.test') returning id" | head -1
}

as_user() {
  # Runs one statement as the signed-in user; errors are expected for losers.
  "${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role authenticated;
    select set_config('request.jwt.claims', '{\"sub\": \"$1\", \"role\": \"authenticated\"}', false);
    $2" >/dev/null 2>&1 || true
}

race() {
  # race <table> <user> <statement>: 8 copies of the statement behind a gate.
  "${PSQL[@]}" -At -c "begin; lock table public.$1 in share mode; select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
  local gate=$!
  sleep 0.4
  local pids=()
  for i in $(seq 1 8); do
    as_user "$2" "${3//@i@/$i}" &
    pids+=($!)
  done
  wait "$gate" "${pids[@]}" || true
}

# --- 1. Eight simultaneous projects when one slot is left --------------------
U=$(new_user project-cap)
q "insert into public.projects (user_id, name) select '$U', 'Project ' || g from generate_series(1, 499) g" >/dev/null
race projects "$U" "insert into public.projects (user_id, name) values ('$U', 'Race @i@');"
[[ "$(q "select count(*) from public.projects where user_id = '$U'")" == "500" ]] \
  || fail "exactly one of 8 simultaneous projects fits under the 500 cap"
echo "  PASS 8 simultaneous projects with one slot left: one is created (500, never more)"

# --- 2. Eight simultaneous stories when one slot is left ---------------------
U=$(new_user story-cap)
q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
   select '$U', gen_random_uuid(), 'Story ' || g, repeat('p', 20), 5, 90 from generate_series(1, 999) g" >/dev/null
race stories "$U" "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
  values ('$U', gen_random_uuid(), 'Race @i@', repeat('p', 20), 5, 90);"
[[ "$(q "select count(*) from public.stories where user_id = '$U'")" == "1000" ]] \
  || fail "exactly one of 8 simultaneous stories fits under the 1000 cap"
echo "  PASS 8 simultaneous stories with one slot left: one is created (1000, never more)"
