#!/usr/bin/env bash
# Concurrency tests for the credit functions, using real parallel connections.
# Called by scripts/test-db.sh with PSQL_ARGS pointing at the throwaway cluster.
#
# Each scenario commits its own fixture user, fires parallel requests, then
# checks the committed outcome in the database.
set -euo pipefail

read -r -a PSQL <<< "$PSQL_ARGS"
q() { "${PSQL[@]}" -At -c "$1"; }
fail() { echo "  FAIL $1" >&2; exit 1; }

new_user() {
  q "insert into auth.users (email) values ('$1@concurrency.test') returning id" | head -1
}

as_service() {
  # Runs one statement as service_role; errors are expected for losers.
  "${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role; $1" >/dev/null 2>&1 || true
}

# --- 1. Two simultaneous 80-credit deductions against a 100-credit balance --
# Deterministic: a gate session holds a share lock on the balance row while
# BOTH deductions start, so neither can finish before the other has begun.
# A correct implementation serializes them on its row lock (one succeeds, the
# other then sees 20 credits). A lock-free read-then-write would let both read
# 100 and both "succeed" (a lost update) — the row-count check catches that.
U=$(new_user overlap)
q "set role service_role; select 1 from public.initialize_user_credits('$U', 100)" >/dev/null

"${PSQL[@]}" -At -c "begin;
  select 1 from public.credit_balances where user_id = '$U' for share;
  select pg_sleep(1.5); commit;" >/dev/null 2>&1 &
GATE=$!
sleep 0.4
OUT_A=$(mktemp); OUT_B=$(mktemp)
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role;
  select 1 from public.deduct_credits('$U', 80, 'overlap-a');" >"$OUT_A" 2>&1 &
A=$!
"${PSQL[@]}" -At -v ON_ERROR_STOP=0 -c "set role service_role;
  select 1 from public.deduct_credits('$U', 80, 'overlap-b');" >"$OUT_B" 2>&1 &
B=$!
wait "$GATE" "$A" "$B" || true

[[ "$(grep -l "insufficient credits" "$OUT_A" "$OUT_B" | wc -l | tr -d ' ')" == "1" ]] \
  || fail "exactly one simultaneous deduction should fail with insufficient credits"
[[ "$(q "select count(*) from public.credit_transactions where user_id = '$U' and type = 'generation'")" == "1" ]] \
  || fail "exactly one deduction should be recorded"
[[ "$(q "select balance from public.credit_balances where user_id = '$U'")" == "20" ]] \
  || fail "final balance should be 20"
rm -f "$OUT_A" "$OUT_B"
echo "  PASS two simultaneous 80-credit deductions on 100: one succeeds, one fails, balance 20 (never -60)"

# --- 2. Twenty simultaneous 15-credit deductions against 100 credits ---------
U=$(new_user burst)
q "set role service_role; select 1 from public.initialize_user_credits('$U', 100)" >/dev/null
for i in $(seq 1 20); do
  as_service "select 1 from public.deduct_credits('$U', 15, 'burst-$i')" &
done
wait
[[ "$(q "select count(*) from public.credit_transactions where user_id = '$U' and type = 'generation'")" == "6" ]] \
  || fail "exactly 6 of 20 deductions should succeed"
[[ "$(q "select balance from public.credit_balances where user_id = '$U'")" == "10" ]] \
  || fail "final balance should be 10"
echo "  PASS 20 simultaneous deductions: exactly 6 succeed, balance 10"

# --- 3. Twenty simultaneous initializations for a brand-new user -------------
U=$(new_user init)
for i in $(seq 1 20); do
  as_service "select 1 from public.initialize_user_credits('$U', 100)" &
done
wait
[[ "$(q "select count(*) from public.credit_balances where user_id = '$U'")" == "1" ]] \
  || fail "exactly one balance row"
[[ "$(q "select count(*) from public.credit_transactions where user_id = '$U' and type = 'initial_grant'")" == "1" ]] \
  || fail "exactly one initial grant"
[[ "$(q "select balance from public.credit_balances where user_id = '$U'")" == "100" ]] \
  || fail "balance should be 100"
echo "  PASS 20 simultaneous initializations: one balance, one grant, 100 credits"

# --- 4. The same idempotent deduction retried 10 times at once ---------------
U=$(new_user retry)
q "set role service_role; select 1 from public.initialize_user_credits('$U', 100)" >/dev/null
for i in $(seq 1 10); do
  as_service "select 1 from public.deduct_credits('$U', 25, 'retry-job')" &
done
wait
[[ "$(q "select count(*) from public.credit_transactions where reference_id = 'retry-job'")" == "1" ]] \
  || fail "a retried deduction must be recorded once"
[[ "$(q "select balance from public.credit_balances where user_id = '$U'")" == "75" ]] \
  || fail "a retried deduction must charge once (balance 75)"
echo "  PASS 10 simultaneous retries of one deduction charge once"

# --- 5. The same refund retried 10 times at once -----------------------------
for i in $(seq 1 10); do
  as_service "select 1 from public.refund_credits('$U', 'retry-job')" &
done
wait
[[ "$(q "select count(*) from public.credit_transactions where type = 'refund' and reference_id = 'retry-job'")" == "1" ]] \
  || fail "a retried refund must be recorded once"
[[ "$(q "select balance from public.credit_balances where user_id = '$U'")" == "100" ]] \
  || fail "a retried refund must credit once (balance 100)"
echo "  PASS 10 simultaneous retries of one refund credit once"

# --- 6. Ledger consistency across everything above ---------------------------
[[ "$(q "select count(*) from public.credit_balances b
         where b.balance <> (select coalesce(sum(amount), 0)
                             from public.credit_transactions t where t.user_id = b.user_id)")" == "0" ]] \
  || fail "every balance must equal the sum of its ledger"
[[ "$(q "select count(*) from public.credit_balances where balance < 0")" == "0" ]] \
  || fail "no balance may be negative"
echo "  PASS balances equal ledger sums; none negative"
