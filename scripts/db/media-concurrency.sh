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
#   6. 8 claims for one story at once — 8 different subjects, nothing else
#      of the user's in progress (the database has no per-user limit) — never
#      put more than 2 jobs in progress in that story, and once one of them
#      finishes exactly one more fits (media_jobs_story_in_flight serializes on
#      the story's advisory lock, 20261011174719_media_story_in_flight.sql).
#   7. A request id reused for a full story while the claim that had it is
#      being deleted is counted and refused once the delete commits — the
#      story stays at 2 — while replays of a live claim's request id still
#      insert nothing and raise nothing, and hold off that claim's delete
#      until they end (the replay check locks the job it finds FOR KEY SHARE,
#      20261011182658_media_story_in_flight_replay.sql).
#   8. 8 location inserts for one story at once, with 36 saved, never take it
#      past 40 locations: exactly 4 fit (the insert guard counts under the
#      story's advisory lock, 20261018220708_media_locations.sql).
#   9. A merge of location A and a rename of A at once, while an extraction
#      holds A (FOR KEY SHARE), never deadlock: the rename wins and the merge
#      is refused as stale (media_location_changed). A rename locks its row
#      before the story's advisory lock, so media_merge_locations takes no
#      advisory lock and locks its two rows in id order.
#  10. An extraction that reuses the name of a location being removed waits
#      for the removal and then makes a new location for its scenes, instead
#      of failing the scene rows' foreign key (media_apply_location_extraction
#      locks the location its name lookup finds FOR KEY SHARE).
#
# The fixtures put every subject whose job stays in progress on a story of its
# own, so they never meet that per-story limit (tests 6 and 7 are about it).
#
# Deterministic: a gate session holds a SHARE lock on the table the racers
# write while they all start, so every racer has read (and, for the lease,
# row-locked) before any can write. A correct implementation serializes the
# decision; a lock-free one would let several decide on the same state.
# Test 7 orders its two sessions through pg_stat_activity instead: the second
# starts only once the first sits inside its open transaction, and the test
# fails unless the second was seen waiting while the first was still open.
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
# The story of test 4's characters (at most one of its jobs is in progress at a time).
STORY=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
           values ('$U', gen_random_uuid(), 'Race', repeat('r', 20), 5, 90) returning id" | head -1)

# --- 1. Eight workers lease at once: no job twice ----------------------------
q "with s as (
     insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
     select '$U', gen_random_uuid(), 'Lease ' || g, repeat('l', 20), 5, 90 from generate_series(1, 40) g returning id
   ), c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select '$U', s.id, 'Lease' from s returning id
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
# 40 stories, each with an episode and a generated script version of one scene.
q "with st as (
     insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
     select '$U', gen_random_uuid(), 'Slot ' || g, repeat('s', 20), 5, 90 from generate_series(1, 40) g returning id
   ), e as (
     insert into public.episodes (user_id, story_id, episode_number) select '$U', st.id, 1 from st returning id
   )
   insert into public.episode_versions
     (episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
   select e.id, '$U', gen_random_uuid(), 'episode', 0, 'fake', 'm', 'v1', 'v1' from e" >/dev/null
q "update public.episode_versions v set status = 'completed', script_text = 'S',
     content = '{\"title\": \"S\", \"scenes\": [{\"number\": 1}]}'
     from public.episodes e join public.stories st on st.id = e.story_id
    where v.episode_id = e.id and st.user_id = '$U' and st.title like 'Slot %'" >/dev/null
q "with s as (
     insert into public.media_shots
       (user_id, story_id, episode_id, episode_version_id, scene_number, prompt, duration_seconds, audio_mode)
     select '$U', e.story_id, e.id, v.id, 1, 'Shot', 5, 'native'
       from public.episode_versions v join public.episodes e on e.id = v.episode_id
       join public.stories st on st.id = e.story_id
      where st.user_id = '$U' and st.title like 'Slot %'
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
q "with s as (
     insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
     select '$U2', gen_random_uuid(), 'Spend ' || g, repeat('s', 20), 5, 90 from generate_series(1, 8) g returning id
   ), c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select '$U2', s.id, 'Spend' from s returning id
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
q "with s as (
     insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
     select '$U3', gen_random_uuid(), 'Extend ' || g, repeat('x', 20), 5, 90 from generate_series(1, 8) g returning id
   ), c as (
     insert into public.media_characters (user_id, story_id, display_name)
     select '$U3', s.id, 'Extend' from s returning id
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

# --- 6. Eight claims for one story at once: at most 2 in progress -------------
# A fresh user with one story of 8 characters and nothing in progress anywhere
# (so only the per-story limit can refuse); each racer claims a reference for
# its own character exactly as the repository does (insert … on conflict
# (user_id, request_id) do nothing returning id).
U4=$(new_user media-story)
STORY4=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
            values ('$U4', gen_random_uuid(), 'Story limit', repeat('f', 20), 5, 90) returning id" | head -1)
q "insert into public.media_characters (user_id, story_id, display_name)
   select '$U4', '$STORY4', 'Flight ' || g from generate_series(1, 8) g" >/dev/null
claim_sql() {
  echo "insert into public.media_jobs
          (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
        values ('$U4', gen_random_uuid(), 'character_reference', '$1', 10, 100, 'storyrace', 'm', 'v1', '{}')
        on conflict (user_id, request_id) do nothing returning id;"
}
# The racers' output: a claimed job's id, or the per-story refusal (ERROR, HINT and CONTEXT lines).
CLAIM_LINES='^[0-9a-f-]{36}$|^ERROR:  media story [0-9a-f-]{36} already has 2 generations in progress$|^HINT:  media_story_in_flight$|^CONTEXT:  PL/pgSQL function public\.media_jobs_story_in_flight\(\) line [0-9]+ at RAISE$'
in_progress() {
  q "select count(*) from public.media_jobs j join public.media_characters c on c.id = j.character_id
      where c.story_id = '$STORY4' and j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')"
}

statements=()
while read -r CHAR; do
  statements+=("$(claim_sql "$CHAR")")
done < <(q "select id from public.media_characters where story_id = '$STORY4' order by id")
[[ "${#statements[@]}" == "8" ]] || fail "fixture: 8 characters in one story"
race media_jobs story "${statements[@]}"
only_lines story "$CLAIM_LINES"

WON=$(cat "$OUT"/story-* | grep -cE '^[0-9a-f-]{36}$' || true)
REFUSED=$(cat "$OUT"/story-* | grep -c '^HINT:  media_story_in_flight$' || true)
[[ "$WON" == "2" && "$REFUSED" == "6" ]] || fail "8 claims for one story at once: $WON claimed, $REFUSED refused (want 2 and 6)"
[[ "$(in_progress)" == "2" ]] || fail "the story has $(in_progress) jobs in progress (want 2)"
ids=$(cat "$OUT"/story-* | grep -E '^[0-9a-f-]{36}$' | sed "s/.*/'&'/" | paste -sd, -)
[[ "$(q "select count(*) from public.media_jobs where id in ($ids) and status = 'claimed' and user_id = '$U4'")" == "2" ]] \
  || fail "the claimed ids aren't the story's two claims"

# One of the two finishes (an unstarted claim cancelled): 7 more claims at once — every character without a
# claim, the six that lost and the one whose claim was cancelled — and exactly one of them fits.
FIRST=$(cat "$OUT"/story-* | grep -E '^[0-9a-f-]{36}$' | head -1)
q "update public.media_jobs set status = 'cancelled' where id = '$FIRST'" >/dev/null
rm -f "$OUT"/story-*
statements=()
while read -r CHAR; do
  statements+=("$(claim_sql "$CHAR")")
done < <(q "select c.id from public.media_characters c
             where c.story_id = '$STORY4'
               and not exists (select 1 from public.media_jobs j where j.character_id = c.id and j.status = 'claimed')
             order by c.id")
[[ "${#statements[@]}" == "7" ]] || fail "fixture: 7 characters without a claim"
race media_jobs story "${statements[@]}"
only_lines story "$CLAIM_LINES"
WON=$(cat "$OUT"/story-* | grep -cE '^[0-9a-f-]{36}$' || true)
[[ "$WON" == "1" ]] || fail "with one place free, $WON of 7 claims at once got it (want exactly 1)"
[[ "$(in_progress)" == "2" ]] || fail "the story has $(in_progress) jobs in progress (want 2)"
echo "  PASS 8 claims for one story at once: exactly 2 in progress; with one place free, exactly 1 of 7 more"

# --- 7. A request id reused on a full story while its claim is deleted --------
# (20261011182658_media_story_in_flight_replay.sql) A fresh user: story FULL
# with two claims in progress and a third character, story OTHER with one
# claim X under request id R. Session A deletes X — an unstarted claim, as the
# repository's deleteClaim does — and keeps its transaction open; meanwhile
# session B claims FULL's third character with the same request id R (request
# ids come from the client). B must wait for A and then be counted: refused,
# FULL stays at 2. (Without the replay check's lock, B sees X, skips the count,
# ON CONFLICT waits for A, finds no conflict once X is gone and inserts a third
# job.) Then the other half of the lock: while a replay of a live claim's
# request id is open, that claim can't be deleted.
U5=$(new_user media-replay)
FULL=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
          values ('$U5', gen_random_uuid(), 'Replay full', repeat('p', 20), 5, 90) returning id" | head -1)
OTHER=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
           values ('$U5', gen_random_uuid(), 'Replay other', repeat('o', 20), 5, 90) returning id" | head -1)
q "insert into public.media_characters (user_id, story_id, display_name)
   select '$U5', '$FULL', 'Replay ' || g from generate_series(1, 3) g" >/dev/null
OTHER_CHAR=$(q "insert into public.media_characters (user_id, story_id, display_name)
                values ('$U5', '$OTHER', 'Replay other') returning id" | head -1)
FULL_CHARS=()
while read -r CHAR; do
  FULL_CHARS+=("$CHAR")
done < <(q "select id from public.media_characters where story_id = '$FULL' order by id")
[[ "${#FULL_CHARS[@]}" == "3" ]] || fail "fixture: 3 characters in the full story"
replay_claim_sql() { # <character> <request id>
  echo "insert into public.media_jobs
          (user_id, request_id, kind, character_id, credits_charged, estimate_usd_micros, provider, model, price_version, input)
        values ('$U5', '$2', 'character_reference', '$1', 10, 100, 'replayrace', 'm', 'v1', '{}')
        on conflict (user_id, request_id) do nothing returning id;"
}
full_in_progress() {
  q "select count(*) from public.media_jobs j join public.media_characters c on c.id = j.character_id
      where c.story_id = '$FULL' and j.status in ('claimed', 'queued', 'running', 'provider_processing', 'reconciling')"
}
# wait_for <what> <query>: polls (up to 10 s) until the query answers 1.
wait_for() {
  local tries=0
  until [[ "$(q "$2")" == "1" ]]; do
    tries=$((tries + 1))
    [[ "$tries" -le 100 ]] || fail "timed out waiting for $1"
    sleep 0.1
  done
}
# The one backend sleeping inside a transaction whose statement contains <marker>, or one waiting on a lock.
sleeping() { echo "select count(*) from pg_stat_activity where wait_event = 'PgSleep' and query like '%$1%'"; }
blocked() { echo "select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query like '%$1%'"; }

FULL_REQUESTS=()
for CHAR in "${FULL_CHARS[0]}" "${FULL_CHARS[1]}"; do
  REQUEST=$(q "select gen_random_uuid()")
  [[ "$(q "set role service_role; $(replay_claim_sql "$CHAR" "$REQUEST")" | grep -cE '^[0-9a-f-]{36}$')" == "1" ]] \
    || fail "fixture: a claim in the full story"
  FULL_REQUESTS+=("$REQUEST")
done
R=$(q "select gen_random_uuid()")
X=$(q "set role service_role; $(replay_claim_sql "$OTHER_CHAR" "$R")" | head -1)
[[ "$X" =~ ^[0-9a-f-]{36}$ ]] || fail "fixture: the other story's claim"
[[ "$(full_in_progress)" == "2" ]] || fail "fixture: the full story has $(full_in_progress) jobs in progress (want 2)"
# Sanity: a plain third claim for the full story is refused.
q "set role service_role; $(replay_claim_sql "${FULL_CHARS[2]}" "$(q 'select gen_random_uuid()')")" >"$OUT/replay-plain" 2>&1 || true
grep -q '^HINT:  media_story_in_flight$' "$OUT/replay-plain" || fail "a plain third claim for the full story wasn't refused: $(cat "$OUT/replay-plain")"

# 7a. A deletes X and holds its transaction; B reuses R on the full story while the delete is uncommitted.
"${PSQL[@]}" -At -c "set role service_role; begin; delete from public.media_jobs where id = '$X' /* replay-delete */; select pg_sleep(4); commit;" \
  >"$OUT/replay-a" 2>&1 &
A_PID=$!
wait_for "the delete to hold its transaction" "$(sleeping replay-delete)"
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; $(replay_claim_sql "${FULL_CHARS[2]}" "$R")" >"$OUT/replay-b" 2>&1 &
B_PID=$!
wait_for "the reused request id's claim to wait for the delete" "$(blocked replayrace)"
[[ "$(q "$(sleeping replay-delete)")" == "1" ]] || fail "fixture timing: the delete committed before the claim was seen waiting"
wait "$A_PID" || fail "the claim's delete failed: $(cat "$OUT/replay-a")"
wait "$B_PID" || true
[[ -z "$(cat "$OUT/replay-a")" ]] || fail "the delete printed: $(cat "$OUT/replay-a")"
bad="$(grep -Ev '^ERROR:  media story [0-9a-f-]{36} already has 2 generations in progress$|^HINT:  media_story_in_flight$|^CONTEXT:  PL/pgSQL function public\.media_jobs_story_in_flight\(\) line [0-9]+ at RAISE$' "$OUT/replay-b" || true)"
[[ -z "$bad" ]] || fail "a request id reused on a full story during its claim's delete was let in: $bad"
grep -q '^HINT:  media_story_in_flight$' "$OUT/replay-b" || fail "a request id reused on a full story during its claim's delete wasn't refused"
[[ "$(full_in_progress)" == "2" ]] || fail "the full story has $(full_in_progress) jobs in progress (want 2)"
[[ "$(q "select count(*) from public.media_jobs where user_id = '$U5' and request_id = '$R'")" == "0" ]] \
  || fail "a job with the deleted claim's request id exists"

# 7b. Replays are still never refused: a full-story request id, and another story's live claim's request id,
# reused on the full story insert nothing and raise nothing (ON CONFLICT DO NOTHING).
R2=$(q "select gen_random_uuid()")
X2=$(q "set role service_role; $(replay_claim_sql "$OTHER_CHAR" "$R2")" | head -1)
[[ "$X2" =~ ^[0-9a-f-]{36}$ ]] || fail "fixture: the other story's second claim"
for REQUEST in "${FULL_REQUESTS[0]}" "$R2"; do
  OUTPUT=$("${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; $(replay_claim_sql "${FULL_CHARS[2]}" "$REQUEST")" 2>&1)
  [[ -z "$OUTPUT" ]] || fail "a replay of an existing request id on the full story wasn't DO NOTHING: $OUTPUT"
done
[[ "$(full_in_progress)" == "2" ]] || fail "the full story has $(full_in_progress) jobs in progress (want 2)"

# 7c. While such a replay's transaction is open, the claim it found can't be deleted (the delete waits).
"${PSQL[@]}" -At -c "set role service_role; begin; $(replay_claim_sql "${FULL_CHARS[2]}" "$R2") /* replay-hold */ select pg_sleep(3); commit;" \
  >"$OUT/replay-hold" 2>&1 &
HOLD_PID=$!
wait_for "the replay to hold its transaction" "$(sleeping replay-hold)"
"${PSQL[@]}" -At -c "set role service_role; delete from public.media_jobs where id = '$X2' /* replay-late-delete */;" \
  >"$OUT/replay-late" 2>&1 &
LATE_PID=$!
wait_for "the delete to wait for the open replay" "$(blocked replay-late-delete)"
[[ "$(q "$(sleeping replay-hold)")" == "1" ]] || fail "fixture timing: the replay committed before the delete was seen waiting"
wait "$HOLD_PID" || fail "the held replay failed: $(cat "$OUT/replay-hold")"
wait "$LATE_PID" || fail "the late delete failed: $(cat "$OUT/replay-late")"
[[ -z "$(cat "$OUT/replay-hold")$(cat "$OUT/replay-late")" ]] || fail "unexpected output: $(cat "$OUT/replay-hold" "$OUT/replay-late")"
[[ "$(q "select count(*) from public.media_jobs where id = '$X2'")" == "0" ]] || fail "the late delete didn't delete the claim"
[[ "$(full_in_progress)" == "2" ]] || fail "the full story has $(full_in_progress) jobs in progress (want 2)"
echo "  PASS a request id reused on a full story while its claim is deleted is counted and refused (still 2); replays of live claims insert nothing, raise nothing and hold off the claim's delete"

# --- 8. Eight location inserts for one story at once: never past 40 ---------
# (20261018220708_media_locations.sql) A fresh user's story with 36 saved
# locations; each racer adds one, as the repository's createLocation does.
# Without the guard's lock every racer would count 36 and all 8 would insert.
U6=$(new_user media-locations)
STORY6=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
            values ('$U6', gen_random_uuid(), 'Location cap', repeat('l', 20), 5, 90) returning id" | head -1)
q "insert into public.media_locations (user_id, story_id, name)
   select '$U6', '$STORY6', 'Place ' || g from generate_series(1, 36) g" >/dev/null
[[ "$(q "select count(*) from public.media_locations where story_id = '$STORY6'")" == "36" ]] || fail "fixture: 36 locations"
statements=()
for n in 1 2 3 4 5 6 7 8; do
  statements+=("insert into public.media_locations (user_id, story_id, name) values ('$U6', '$STORY6', 'Racer $n') returning id;")
done
race media_locations locations "${statements[@]}"
# The racers' output: a new location's id, or the cap's refusal (ERROR, HINT and CONTEXT lines).
only_lines locations '^[0-9a-f-]{36}$|^ERROR:  location limit reached \(40 per story\)$|^HINT:  media_location_limit$|^CONTEXT:  PL/pgSQL function public\.media_locations_guard\(\) line [0-9]+ at RAISE$'
WON=$(cat "$OUT"/locations-* | grep -cE '^[0-9a-f-]{36}$' || true)
REFUSED=$(cat "$OUT"/locations-* | grep -c '^HINT:  media_location_limit$' || true)
[[ "$WON" == "4" && "$REFUSED" == "4" ]] || fail "8 location inserts at 36: $WON added, $REFUSED refused (want 4 and 4)"
[[ "$(q "select count(*) from public.media_locations where story_id = '$STORY6'")" == "40" ]] \
  || fail "the story has $(q "select count(*) from public.media_locations where story_id = '$STORY6'") locations (want 40)"
echo "  PASS 8 location inserts for one story at once with 36 saved: exactly 4 fit (40, never more)"

# --- 9. A merge and a rename of its source at once: no deadlock --------------
# (20261018220708_media_locations.sql) G holds a KEY SHARE lock on A, as an
# extraction mapping scenes to A does; the merge of A into B waits for it,
# then the rename of A starts. A rename locks its row and then takes the
# story's advisory lock: a merge that held that lock while waiting for A
# would deadlock with it once G ends.
U7=$(new_user media-merge)
STORY7=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
            values ('$U7', gen_random_uuid(), 'Merge race', repeat('m', 20), 5, 90) returning id" | head -1)
A7=$(q "insert into public.media_locations (user_id, story_id, name) values ('$U7', '$STORY7', 'Hall A') returning id" | head -1)
B7=$(q "insert into public.media_locations (user_id, story_id, name) values ('$U7', '$STORY7', 'Hall B') returning id" | head -1)
"${PSQL[@]}" -At -c "begin; select 1 from public.media_locations where id = '$A7' for key share /* merge-gate */; select pg_sleep(4); commit;" \
  >"$OUT/merge-gate" 2>&1 &
G_PID=$!
wait_for "the extraction's lock on A" "$(sleeping merge-gate)"
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; select public.media_merge_locations('$U7', '$A7', '$B7', 1) /* merge-a-into-b */;" \
  >"$OUT/merge-m" 2>&1 &
M_PID=$!
wait_for "the merge to wait for A" "$(blocked merge-a-into-b)"
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; update public.media_locations set name = 'Hall A2' where id = '$A7' /* rename-a */;" \
  >"$OUT/merge-r" 2>&1 &
R_PID=$!
wait_for "the rename to wait" "$(blocked rename-a)"
[[ "$(q "$(sleeping merge-gate)")" == "1" ]] || fail "fixture timing: the extraction's lock ended before the rename was seen waiting"
wait "$G_PID" "$M_PID" "$R_PID" || true
if grep -q 'deadlock' "$OUT/merge-m" "$OUT/merge-r"; then
  fail "a merge and a rename of its source deadlocked: $(cat "$OUT/merge-m" "$OUT/merge-r")"
fi
[[ "$(cat "$OUT/merge-gate")" == "1" ]] || fail "the extraction's lock failed: $(cat "$OUT/merge-gate")"
[[ -z "$(cat "$OUT/merge-r")" ]] || fail "the rename failed: $(cat "$OUT/merge-r")"
grep -q '^HINT:  media_location_changed$' "$OUT/merge-m" || fail "the merge of a renamed location wasn't refused as stale: $(cat "$OUT/merge-m")"
[[ "$(q "select name || ' ' || revision from public.media_locations where id = '$A7'")" == "Hall A2 2" ]] \
  || fail "the renamed location: $(q "select name || ' ' || revision from public.media_locations where id = '$A7'")"
[[ "$(q "select count(*) from public.media_locations where story_id = '$STORY7'")" == "2" ]] || fail "the stale merge removed a location"
echo "  PASS a merge and a rename of its source at once don't deadlock: the rename wins, the merge is refused as stale"

# --- 10. An extraction reuses the name of a location being removed -----------
# (20261018220708_media_locations.sql) D removes "Harbor" and holds its
# transaction while the extraction's answer names a new "Harbor": the
# extraction waits for D, then makes a new Harbor for the scene. Without the
# name lookup's lock it would map the scene to the removed one and fail
# (23503 on media_location_scenes_location_fk), losing the whole answer.
U8=$(new_user media-apply)
STORY8=$(q "insert into public.stories (user_id, request_id, title, premise, episode_count, episode_length_seconds)
            values ('$U8', gen_random_uuid(), 'Apply race', repeat('a', 20), 5, 90) returning id" | head -1)
SV8=$(q "insert into public.story_versions (story_id, user_id, request_id, kind, brief, prompt_version, schema_version)
         values ('$STORY8', '$U8', gen_random_uuid(), 'story', '{}', 'v1', 'v1') returning id" | head -1)
q "update public.story_versions set status = 'completed', content = '{\"bible\": {}, \"outline\": {\"episodes\": []}}'
    where id = '$SV8'" >/dev/null
E8=$(q "insert into public.episodes (user_id, story_id, episode_number) values ('$U8', '$STORY8', 1) returning id" | head -1)
EV8=$(q "insert into public.episode_versions
           (episode_id, user_id, request_id, kind, credits_charged, provider, model, prompt_version, schema_version)
         values ('$E8', '$U8', gen_random_uuid(), 'episode', 0, 'fake', 'm', 'v1', 'v1') returning id" | head -1)
q "update public.episode_versions set status = 'completed', script_text = 'EPISODE',
     content = '{\"title\": \"e\", \"scenes\": [{\"number\": 1, \"location\": \"Harbor\", \"timeOfDay\": \"night\"}]}'
    where id = '$EV8'" >/dev/null
H8=$(q "insert into public.media_locations (user_id, story_id, name, description) values ('$U8', '$STORY8', 'Harbor', 'Old.') returning id" | head -1)
RUN8=$(q "insert into public.visual_bible_runs
            (user_id, story_id, request_id, kind, story_version_id, episode_versions, credits_charged, provider, model,
             prompt_version, schema_version)
          values ('$U8', '$STORY8', gen_random_uuid(), 'locations', '$SV8',
                  jsonb_build_array(jsonb_build_object('episodeNumber', 1, 'episodeId', '$E8', 'episodeVersionId', '$EV8')),
                  10, 'fake', 'm', 'locations-v1', 'locations-v1') returning id" | head -1)
[[ "$RUN8" =~ ^[0-9a-f-]{36}$ ]] || fail "fixture: the locations run"
"${PSQL[@]}" -At -c "set role service_role; begin; delete from public.media_locations where id = '$H8' /* harbor-delete */; select pg_sleep(4); commit;" \
  >"$OUT/apply-d" 2>&1 &
D_PID=$!
wait_for "the removal to hold its transaction" "$(sleeping harbor-delete)"
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; select public.media_apply_location_extraction('$U8', '$RUN8',
   '[{\"name\": \"Harbor\", \"description\": \"New.\", \"dayNotes\": \"\", \"nightNotes\": \"\"}]',
   '[{\"episodeVersionId\": \"$EV8\", \"sceneNumber\": 1, \"newLocationIndex\": 0}]', 0, null, 1, 1, 1) /* apply-harbor */;" \
  >"$OUT/apply-a" 2>&1 &
A_PID=$!
wait_for "the extraction to wait for the removal" "$(blocked apply-harbor)"
[[ "$(q "$(sleeping harbor-delete)")" == "1" ]] || fail "fixture timing: the removal committed before the extraction was seen waiting"
wait "$D_PID" "$A_PID" || true
[[ -z "$(cat "$OUT/apply-d")" ]] || fail "the removal failed: $(cat "$OUT/apply-d")"
if grep -q '^ERROR' "$OUT/apply-a"; then
  fail "an extraction reusing a removed location's name failed: $(cat "$OUT/apply-a")"
fi
NEW8=$(q "select id from public.media_locations where story_id = '$STORY8' and name = 'Harbor' and description = 'New.'")
[[ "$NEW8" =~ ^[0-9a-f-]{36}$ && "$NEW8" != "$H8" ]] || fail "the extraction made no new Harbor"
[[ "$(q "select count(*) from public.media_locations where story_id = '$STORY8'")" == "1" ]] || fail "the old Harbor is still there"
[[ "$(q "select location_id || ' ' || assigned_by from public.media_location_scenes where episode_version_id = '$EV8' and scene_number = 1")" \
   == "$NEW8 ai" ]] || fail "the scene isn't mapped to the new Harbor"
[[ "$(q "select status from public.visual_bible_runs where id = '$RUN8'")" == "completed" ]] || fail "the extraction's run didn't complete"
echo "  PASS an extraction reusing the name of a location being removed waits for it and makes a new one for its scenes"
