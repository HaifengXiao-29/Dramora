#!/usr/bin/env bash
# Concurrency tests for the media job lease and the spending caps
# (supabase/migrations/20261010134700_media.sql), with real parallel
# connections. Called by scripts/test-db.sh with PSQL_ARGS for the throwaway
# cluster; commits its own fixture users.
#
#   1. 8 workers leasing at once never lease the same job (FOR UPDATE SKIP
#      LOCKED and the lease re-check in media_claim_jobs).
#   2. 8 workers leasing queued video jobs at once never take more than the
#      provider's concurrency slots (the slot decision serializes on its
#      advisory lock and counts jobs just handed out).
#   3. 8 reservations at once never take a user past the daily cap, and 8
#      users at once never take everyone past the global cap
#      (media_reserve_spend serializes on its advisory lock).
#   4. Storing a result and settling its job at the same time never leave a
#      refunded job with a ready result, whichever commits first (the asset
#      insert locks the job row FOR SHARE; the settlement drops the result).
#   5. 8 image retries at once never take a user past the daily cap
#      (media_extend_spend serializes on media_reserve_spend's advisory lock,
#      20261011162753_media_spend_extend.sql).
#
# Deterministic: a gate session holds a SHARE lock on the table the racers
# write while they all start, so every racer has read (and, for the lease,
# row-locked) before any can write. A correct implementation serializes the
# decision; a lock-free one would let several decide on the same state.
set -euo pipefail

read -r -a PSQL <<< "$PSQL_ARGS"
q() { "${PSQL[@]}" -At -c "$1"; }
fail() { echo "  FAIL $1" >&2; exit 1; }

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

new_user() {
  q "insert into auth.users (email) values ('$1@concurrency.test') returning id" | head -1
}

# race <table> <name> <statement…>: runs each statement (as service_role) in
# its own connection behind a gate, writing its output to $OUT/<name>-<n>.
race() {
  local table=$1 name=$2
  shift 2
  "${PSQL[@]}" -At -c "begin; lock table public.$table in share mode; select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
  local gate=$!
  sleep 0.4
  local pids=() n=0
  for statement in "$@"; do
    n=$((n + 1))
    "${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; $statement" >"$OUT/$name-$n" 2>&1 &
    pids+=($!)
  done
  wait "$gate" "${pids[@]}" || true
}

# All lines the racers printed must match a pattern (anything else is an error message).
only_lines() {
  local bad
  bad="$(cat "$OUT/$1"-* | grep -Ev "$2" || true)"
  [[ -z "$bad" ]] || fail "$1: unexpected output: $bad"
}

U=$(new_user media-race)
STORY=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
           values ('$U', gen_random_uuid(), 'Race', repeat('r', 20), 5, 90) returning id" | head -1)
EPISODE=$(q "insert into public.episodes (user_id, story_id, episode_number) values ('$U', '$STORY', 1) returning id" | head -1)
VERSION=$(q "insert into public.episode_versions
               (episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
             values ('$EPISODE', '$U', gen_random_uuid(), 'episode', 0, 'fake', 'm', 'v1', 'v1') returning id" | head -1)
q "update public.episode_versions set status = 'completed', script_text = 'R',
     content = '{\"title\": \"R\", \"scenes\": [{\"number\": 1}]}' where id = '$VERSION'" >/dev/null

# --- 1. Eight workers lease at once: no job twice ----------------------------
q "with c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select '$U', '$STORY', 'Lease ' || g from generate_series(1, 40) g returning id
   )
   insert into public.media_jobs
     (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
   select '$U', gen_random_uuid(), 'character_reference', c.id, 10, 0, 'leaserace', 'm', 'v1', '{}' from c" >/dev/null
q "update public.media_jobs set status = 'queued', next_run_at = now() - interval '1 minute' where provider = 'leaserace'" >/dev/null

statements=()
for i in $(seq 1 8); do
  statements+=("select id from public.media_claim_jobs('lease-$i', 10, 120, '{}');")
done
race media_jobs lease "${statements[@]}"
only_lines lease '^[0-9a-f-]{36}$'

TOTAL=$(cat "$OUT"/lease-* | wc -l | tr -d ' ')
DISTINCT=$(cat "$OUT"/lease-* | sort -u | wc -l | tr -d ' ')
[[ "$TOTAL" -ge 10 ]] || fail "the workers leased only $TOTAL of 40 due jobs"
[[ "$TOTAL" == "$DISTINCT" ]] || fail "a job was leased twice ($TOTAL leases of $DISTINCT jobs)"
[[ "$(q "select count(*) from public.media_jobs where provider = 'leaserace' and lease_owner like 'lease-%'")" == "$TOTAL" ]] \
  || fail "the database holds a different number of leases than the workers got"
WORKERS=0
for i in $(seq 1 8); do
  n=$(wc -l < "$OUT/lease-$i" | tr -d ' ')
  [[ "$n" -le 10 ]] || fail "worker $i leased $n jobs (limit 10)"
  if [[ "$n" -gt 0 ]]; then
    WORKERS=$((WORKERS + 1))
    ids=$(sed "s/.*/'&'/" "$OUT/lease-$i" | paste -sd, -)
    [[ "$(q "select count(*) from public.media_jobs where id in ($ids) and lease_owner = 'lease-$i'")" == "$n" ]] \
      || fail "worker $i got jobs leased to someone else"
  fi
done
echo "  PASS 8 workers leasing at once: $TOTAL jobs leased by $WORKERS workers, none twice, each to the worker that got it"
q "update public.media_jobs set status = 'failed', error_code = 'PROVIDER_FAILED' where provider = 'leaserace'" >/dev/null

# --- 2. Eight workers lease queued video jobs at once: 3 slots, 3 leases ------
q "with s as (
     insert into public.media_shots
       (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
     select '$U', '$STORY', '$EPISODE', '$VERSION', 1, 'Shot ' || g, 5, 'native' from generate_series(1, 40) g
     returning id
   )
   insert into public.media_jobs
     (user_id, request_id, kind, shot_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
   select '$U', gen_random_uuid(), 'video_clip', s.id, 100, 0, 'slotrace', 'm', 'v1', '{}' from s" >/dev/null
q "update public.media_jobs set status = 'queued', next_run_at = now() - interval '1 minute' where provider = 'slotrace'" >/dev/null

statements=()
for i in $(seq 1 8); do
  statements+=("select id from public.media_claim_jobs('slot-$i', 10, 120, '{\"slotrace\": 3}');")
done
race media_jobs slot "${statements[@]}"
only_lines slot '^[0-9a-f-]{36}$'

TOTAL=$(cat "$OUT"/slot-* | wc -l | tr -d ' ')
[[ "$TOTAL" == "3" ]] || fail "8 workers leased $TOTAL queued video jobs with 3 provider slots"
[[ "$(q "select count(*) from public.media_jobs where provider = 'slotrace' and lease_owner is not null")" == "3" ]] \
  || fail "the database holds a different number of video leases than 3"
echo "  PASS 8 workers leasing queued video jobs at once with 3 provider slots: exactly 3 leased"

# --- 3a. Eight reservations of one user at once: the daily cap holds ----------
U2=$(new_user media-spend)
STORY2=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
            values ('$U2', gen_random_uuid(), 'Spend', repeat('s', 20), 5, 90) returning id" | head -1)
q "with c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select '$U2', '$STORY2', 'Spend ' || g from generate_series(1, 8) g returning id
   )
   insert into public.media_jobs
     (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
   select '$U2', gen_random_uuid(), 'character_reference', c.id, 10, 300, 'spendrace', 'm', 'v1', '{}' from c" >/dev/null

BIG=1000000000000
statements=()
while read -r JOB; do
  statements+=("select public.media_reserve_spend('$JOB', '$U2', 300, 1000, $BIG, $BIG, $BIG);")
done < <(q "select id from public.media_jobs where provider = 'spendrace' order by id")
[[ "${#statements[@]}" == "8" ]] || fail "fixture: 8 claimed jobs"
race media_spend_reservations spend "${statements[@]}"
only_lines spend '^[tf]$'

[[ "$(cat "$OUT"/spend-* | grep -c '^t$')" == "3" ]] || fail "exactly 3 of 8 reservations of 300 fit under a 1000 daily cap"
[[ "$(q "select count(*) || '/' || sum(estimate_micros) from public.media_spend_reservations where user_id = '$U2'")" == "3/900" ]] \
  || fail "3 reservations, 900 micro-dollars reserved"
echo "  PASS 8 simultaneous reservations of 300 under a 1000 daily cap: 3 reserved (900, never more)"

# --- 3b. Eight users at once: the global cap holds ----------------------------
q "with u as (
     insert into auth.users (email) select 'media-global-' || g || '@concurrency.test' from generate_series(1, 8) g
     returning id
   ), s as (
     insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
     select id, gen_random_uuid(), 'Global', repeat('g', 20), 5, 90 from u returning id, user_id
   ), c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select user_id, id, 'Global' from s returning id, user_id
   )
   insert into public.media_jobs
     (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
   select c.user_id, gen_random_uuid(), 'character_reference', c.id, 10, 300, 'globalrace', 'm', 'v1', '{}' from c" >/dev/null

# Everyone's spend this UTC day so far, plus room for exactly 3 more.
SPENT=$(q "select coalesce(sum(coalesce(actual_micros, estimate_micros)), 0) from public.media_spend_reservations
           where released_at is null and day = (now() at time zone 'utc')::date")
CAP=$((SPENT + 1000))
statements=()
while IFS='|' read -r JOB OWNER; do
  statements+=("select public.media_reserve_spend('$JOB', '$OWNER', 300, $BIG, $BIG, $CAP, $BIG);")
done < <(q "select id, user_id from public.media_jobs where provider = 'globalrace' order by id")
[[ "${#statements[@]}" == "8" ]] || fail "fixture: 8 users with a claimed job"
race media_spend_reservations global "${statements[@]}"
only_lines global '^[tf]$'

[[ "$(cat "$OUT"/global-* | grep -c '^t$')" == "3" ]] || fail "exactly 3 of 8 users' reservations fit under the global cap"
[[ "$(q "select coalesce(sum(coalesce(actual_micros, estimate_micros)), 0) from public.media_spend_reservations
         where released_at is null and day = (now() at time zone 'utc')::date")" -le "$CAP" ]] \
  || fail "the global daily spend went past the cap"
echo "  PASS 8 users reserving at once under the global daily cap: 3 reserved (never past the cap)"

# --- 4. A result stored while its job is being settled -------------------------
# Two jobs whose worker lost its lease mid-save; another worker interrupts them.
settle_job() {
  local name=$1 char job
  char=$(q "insert into public.media_characters (user_id, story_id, display_name) values ('$U', '$STORY', '$name') returning id" | head -1)
  job=$(q "insert into public.media_jobs
             (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
           values ('$U', gen_random_uuid(), 'character_reference', '$char', 10, 0, 'settlerace', 'm', 'v1', '{}') returning id" | head -1)
  q "update public.media_jobs set status = 'queued' where id = '$job'" >/dev/null
  q "update public.media_jobs set status = 'running', lease_owner = 'w-new', lease_expires_at = now() + interval '2 minutes'
     where id = '$job'" >/dev/null
  echo "$job|$char"
}
asset_sql() {
  echo "insert into public.media_assets (user_id, story_id, kind, character_id, job_id, bucket, path, mime, byte_size, width, height, sha256)
        values ('$U', '$STORY', 'character_reference', '$2', '$1', 'media', 'race/$1.png', 'image/png', 10, 768, 1376, repeat('e', 64))"
}
settle_sql() {
  echo "update public.media_jobs set status = 'failed', error_code = 'INTERRUPTED' where id = '$1'"
}

# 4a. The settlement commits first: the store waits for it, then is refused.
IFS='|' read -r JOB_A CHAR_A <<< "$(settle_job 'Settle first')"
"${PSQL[@]}" -At -c "set role service_role; begin; $(settle_sql "$JOB_A"); select pg_sleep(1); commit;" >/dev/null 2>&1 &
first=$!
sleep 0.4
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; $(asset_sql "$JOB_A" "$CHAR_A");" >"$OUT/settle-a" 2>&1 || true
wait "$first"
grep -q "stores no result" "$OUT/settle-a" || fail "a result stored after its job was refunded: $(cat "$OUT/settle-a")"
[[ "$(q "select count(*) from public.media_assets where job_id = '$JOB_A' and status = 'ready'")" == "0" ]] \
  || fail "a refunded job has a ready result (store after settle)"

# 4b. The store commits first: the settlement waits for it, then drops the result.
IFS='|' read -r JOB_B CHAR_B <<< "$(settle_job 'Store first')"
"${PSQL[@]}" -At -c "set role service_role; begin; $(asset_sql "$JOB_B" "$CHAR_B"); select pg_sleep(1); commit;" >/dev/null 2>&1 &
first=$!
sleep 0.4
"${PSQL[@]}" -At -c "set role service_role; $(settle_sql "$JOB_B");" >/dev/null
wait "$first"
[[ "$(q "select status from public.media_jobs where id = '$JOB_B'")" == "failed" ]] || fail "fixture: the job was settled"
[[ "$(q "select count(*) from public.media_assets where job_id = '$JOB_B' and status = 'ready'")" == "0" ]] \
  || fail "a refunded job has a ready result (settle during the store)"
[[ "$(q "select count(*) from public.media_storage_tombstones where path = 'race/$JOB_B.png'")" == "1" ]] \
  || fail "the dropped result's file has no tombstone"
echo "  PASS storing a result while its job is settled: never a ready result for a refunded job, whichever commits first"

# --- 5. Eight image retries of one user at once: the daily cap holds -----------
# Eight queued image jobs of a fresh user, each with a live reservation of 100
# (800 today); each worker raises its job's to 200 before its next call. A 1100
# daily cap leaves room for exactly 3 of the 8.
U3=$(new_user media-extend)
STORY3=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
            values ('$U3', gen_random_uuid(), 'Extend', repeat('x', 20), 5, 90) returning id" | head -1)
q "with c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select '$U3', '$STORY3', 'Extend ' || g from generate_series(1, 8) g returning id
   )
   insert into public.media_jobs
     (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
   select '$U3', gen_random_uuid(), 'character_reference', c.id, 10, 100, 'extendrace', 'm', 'v1', '{}' from c" >/dev/null
while read -r JOB; do
  [[ "$(q "select public.media_reserve_spend('$JOB', '$U3', 100, $BIG, $BIG, $BIG, $BIG)")" == "t" ]] || fail "fixture: reserved"
done < <(q "select id from public.media_jobs where provider = 'extendrace' order by id")
q "update public.media_jobs set status = 'queued' where provider = 'extendrace'" >/dev/null

statements=()
while read -r JOB; do
  statements+=("select public.media_extend_spend('$JOB', '$U3', 200, 1100, $BIG, $BIG, $BIG);")
done < <(q "select id from public.media_jobs where provider = 'extendrace' order by id")
[[ "${#statements[@]}" == "8" ]] || fail "fixture: 8 queued jobs with a reservation"
race media_spend_reservations extend "${statements[@]}"
only_lines extend '^[tf]$'

[[ "$(cat "$OUT"/extend-* | grep -c '^t$')" == "3" ]] || fail "exactly 3 of 8 retries of 100 more fit under an 1100 daily cap"
[[ "$(q "select sum(coalesce(actual_micros, estimate_micros)) || '/' || count(*) filter (where actual_micros = 200)
         from public.media_spend_reservations where user_id = '$U3'")" == "1100/3" ]] \
  || fail "1100 micro-dollars counted, 3 reservations raised"
echo "  PASS 8 simultaneous image retries of 100 more under an 1100 daily cap: 3 allowed (1100, never more)"
