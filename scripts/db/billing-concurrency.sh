#!/usr/bin/env bash
# Concurrent delivery of the same Stripe event: exactly one delivery may claim
# it; concurrent rate-limited requests: exactly one may pass. Called by
# scripts/test-db.sh with PSQL_ARGS for the throwaway cluster.
set -euo pipefail

read -r -a PSQL <<< "$PSQL_ARGS"
q() { "${PSQL[@]}" -At -c "$1"; }
fail() { echo "  FAIL $1" >&2; exit 1; }

OUT=$(mktemp -d)

# --- 1. 20 simultaneous deliveries of a brand-new event ----------------------
for i in $(seq 1 20); do
  "${PSQL[@]}" -At -c "set role service_role; select public.claim_stripe_event('evt_Concurrent1', 'invoice.paid');" \
    >"$OUT/claim-$i" 2>&1 &
done
wait
CLAIMED=$(cat "$OUT"/claim-* | grep -c '^claimed$' || true)
BUSY=$(cat "$OUT"/claim-* | grep -c '^in_progress$' || true)
[[ "$CLAIMED" == "1" ]] || fail "exactly one delivery must claim a new event (got $CLAIMED)"
[[ "$BUSY" == "19" ]] || fail "the other 19 must see in_progress (got $BUSY)"
[[ "$(q "select count(*) from public.stripe_webhook_events where stripe_event_id = 'evt_Concurrent1'")" == "1" ]] \
  || fail "exactly one event row"
echo "  PASS 20 simultaneous deliveries: one claims, 19 see in progress, one row"

# --- 2. Retrying a failed event from 20 deliveries at once -------------------
q "set role service_role; select public.fail_stripe_event('evt_Concurrent1', 'transient');" >/dev/null
rm -f "$OUT"/claim-*
for i in $(seq 1 20); do
  "${PSQL[@]}" -At -c "set role service_role; select public.claim_stripe_event('evt_Concurrent1', 'invoice.paid');" \
    >"$OUT/claim-$i" 2>&1 &
done
wait
CLAIMED=$(cat "$OUT"/claim-* | grep -c '^claimed$' || true)
[[ "$CLAIMED" == "1" ]] || fail "exactly one delivery may re-claim a failed event (got $CLAIMED)"
[[ "$(q "select attempts from public.stripe_webhook_events where stripe_event_id = 'evt_Concurrent1'")" == "2" ]] \
  || fail "one retry attempt recorded"
echo "  PASS 20 simultaneous retries of a failed event: exactly one re-claims it"

# --- 3. After processing, every duplicate is acknowledged --------------------
q "set role service_role; select public.complete_stripe_event('evt_Concurrent1', 'done');" >/dev/null
rm -f "$OUT"/claim-*
for i in $(seq 1 10); do
  "${PSQL[@]}" -At -c "set role service_role; select public.claim_stripe_event('evt_Concurrent1', 'invoice.paid');" \
    >"$OUT/claim-$i" 2>&1 &
done
wait
[[ "$(cat "$OUT"/claim-* | grep -c '^already_processed$' || true)" == "10" ]] \
  || fail "all duplicates of a processed event must be acknowledged"
echo "  PASS 10 duplicate deliveries after processing: all acknowledged, none re-run"

# --- 4. 20 simultaneous requests for the same user-triggered Stripe action ---
RL_USER=c3c3c3c3-0000-4000-8000-000000000003
q "insert into auth.users (id, email) values ('$RL_USER', 'ratelimit@test.local') on conflict do nothing;" >/dev/null
rm -f "$OUT"/claim-*
for i in $(seq 1 20); do
  "${PSQL[@]}" -At -c "set role service_role; select public.begin_billing_operation('$RL_USER', 'subscription', 0, 180);" \
    >"$OUT/claim-$i" 2>&1 &
done
wait
ALLOWED=$(cat "$OUT"/claim-* | grep -c '^t$' || true)
DENIED=$(cat "$OUT"/claim-* | grep -c '^f$' || true)
[[ "$ALLOWED" == "1" && "$DENIED" == "19" ]] || fail "exactly one of 20 concurrent operations may take the lock (got $ALLOWED/$DENIED)"
q "delete from auth.users where id = '$RL_USER';" >/dev/null
echo "  PASS 20 simultaneous locked operations: exactly one runs"

rm -rf "$OUT"
