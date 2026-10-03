-- Credit system tests: initialization, deduction, refunds, grants,
-- idempotency, integrity guards and RLS. Runs in a rolled-back transaction.
-- Concurrency is tested separately (scripts/db/credits-concurrency.sh) because
-- it needs real parallel connections.

\set ON_ERROR_STOP on
\set QUIET on

begin;

insert into auth.users (id, email) values
  ('a1a1a1a1-0000-4000-8000-000000000001', 'alice@example.test'),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'bob@example.test'),
  ('c3c3c3c3-0000-4000-8000-000000000003', 'carol@example.test'),
  ('d4d4d4d4-0000-4000-8000-000000000004', 'dave@example.test');

-- Trusted server code runs as service_role.
set local role service_role;

-- ------------------------------------------------------------ Initialization
do $$
declare r record;
begin
  select * into r from public.initialize_user_credits('a1a1a1a1-0000-4000-8000-000000000001', 100);
  assert r.applied and r.balance_after = 100, 'first initialization grants the signup credits';

  select * into r from public.initialize_user_credits('a1a1a1a1-0000-4000-8000-000000000001', 100);
  assert not r.applied and r.balance_after = 100, 'repeat initialization is a no-op';

  assert (select count(*) from public.credit_transactions
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001' and type = 'initial_grant') = 1,
    'exactly one initial grant';
  assert (select lifetime_credits from public.credit_balances
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 100,
    'initial grant counts toward lifetime credits';
  raise notice 'PASS initialization grants signup credits exactly once';
end $$;

do $$
declare r record;
begin
  select * into r from public.initialize_user_credits('c3c3c3c3-0000-4000-8000-000000000003', 0);
  assert not r.applied and r.balance_after = 0, 'zero signup credits creates an empty balance';
  assert (select count(*) from public.credit_transactions
          where user_id = 'c3c3c3c3-0000-4000-8000-000000000003') = 0,
    'zero signup credits writes no ledger entry';

  begin
    perform public.initialize_user_credits('c3c3c3c3-0000-4000-8000-000000000003', -5);
    raise exception 'FAIL: negative signup amount accepted';
  exception when sqlstate 'CR003' then null;
  end;

  assert not exists (select 1 from public.credit_balances
                     where user_id = 'd4d4d4d4-0000-4000-8000-000000000004'),
    'users without initialization have no balance row';
  raise notice 'PASS zero/negative signup amounts and missing balances are handled';
end $$;

-- ----------------------------------------------------------------- Deduction
do $$
declare r record;
begin
  select * into r from public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 30, 'job-1');
  assert r.applied and r.amount = -30 and r.balance_after = 70, 'deduction lowers the balance';

  select * into r from public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 30, 'job-1');
  assert not r.applied and r.balance_after = 70, 'replaying a deduction does not charge twice';

  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 25, 'job-1');
    raise exception 'FAIL: reused reference with a different amount';
  exception when sqlstate 'CR002' then null;
  end;
  raise notice 'PASS deduction is applied once per reference';
end $$;

do $$
begin
  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 1000, 'job-too-big');
    raise exception 'FAIL: deducted more than the balance';
  exception when sqlstate 'CR001' then null;
  end;
  assert (select balance from public.credit_balances
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 70,
    'failed deduction leaves the balance unchanged';
  assert not exists (select 1 from public.credit_transactions where reference_id = 'job-too-big'),
    'failed deduction writes no ledger entry';
  raise notice 'PASS insufficient credits are rejected without side effects';
end $$;

do $$
declare r record;
begin
  select * into r from public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 70, 'job-2');
  assert r.applied and r.balance_after = 0, 'deducting the exact balance reaches zero';

  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 1, 'job-3');
    raise exception 'FAIL: deducted from an empty balance';
  exception when sqlstate 'CR001' then null;
  end;
  raise notice 'PASS exact-balance deduction reaches zero and stops there';
end $$;

do $$
begin
  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 0, 'job-zero');
    raise exception 'FAIL: zero deduction accepted';
  exception when sqlstate 'CR003' then null;
  end;
  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', -5, 'job-negative');
    raise exception 'FAIL: negative deduction accepted';
  exception when sqlstate 'CR003' then null;
  end;
  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5, 'job-x', 'refund');
    raise exception 'FAIL: deduction with a credit type accepted';
  exception when sqlstate 'CR005' then null;
  end;
  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5, '');
    raise exception 'FAIL: deduction without reference accepted';
  exception when sqlstate 'CR005' then null;
  end;
  begin
    perform public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5, null);
    raise exception 'FAIL: deduction with null reference accepted';
  exception when sqlstate 'CR005' then null;
  end;
  raise notice 'PASS invalid deduction amounts, types and references are rejected';
end $$;

-- -------------------------------------------------------------------- Refund
do $$
declare r record;
begin
  select * into r from public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'job-2');
  assert r.applied and r.amount = 70 and r.balance_after = 70, 'full refund restores the charge';
  assert (select count(*) from public.credit_transactions
          where type = 'refund' and reference_id = 'job-2') = 1,
    'refund writes a ledger entry';

  select * into r from public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'job-2');
  assert not r.applied and r.balance_after = 70, 'duplicate refund does not double-credit';
  assert (select balance from public.credit_balances
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 70,
    'balance unchanged after duplicate refund';

  assert (select lifetime_credits from public.credit_balances
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 100,
    'refunds do not count toward lifetime credits';
  raise notice 'PASS refund restores credits once and is recorded';
end $$;

do $$
declare r record;
begin
  begin
    perform public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'job-1', 31);
    raise exception 'FAIL: refunded more than was charged';
  exception when sqlstate 'CR004' then null;
  end;

  select * into r from public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'job-1', 10);
  assert r.applied and r.balance_after = 80, 'partial refund';

  begin
    perform public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'job-1', 20);
    raise exception 'FAIL: second refund for the same charge';
  exception when sqlstate 'CR002' then null;
  end;

  begin
    perform public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'never-charged');
    raise exception 'FAIL: refund without a charge';
  exception when sqlstate 'CR004' then null;
  end;

  begin
    perform public.refund_credits('b2b2b2b2-0000-4000-8000-000000000002', 'job-1');
    raise exception 'FAIL: refunded another user''s charge';
  exception when sqlstate 'CR004' then null;
  end;
  raise notice 'PASS refunds are limited to one, at most the charge, for the charged user';
end $$;

-- --------------------------------------------------------------------- Grant
do $$
declare r record;
begin
  select * into r from public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 500,
    'subscription_grant', 'sub:a1:2026-10', 'October plan credits');
  assert r.applied and r.balance_after = 580, 'subscription grant adds credits';

  select * into r from public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 500,
    'subscription_grant', 'sub:a1:2026-10');
  assert not r.applied and r.balance_after = 580, 'replayed grant is a no-op';

  begin
    perform public.grant_credits('b2b2b2b2-0000-4000-8000-000000000002', 500,
      'subscription_grant', 'sub:a1:2026-10');
    raise exception 'FAIL: reference reused for another user';
  exception when sqlstate 'CR002' then null;
  end;

  assert (select lifetime_credits from public.credit_balances
          where user_id = 'a1a1a1a1-0000-4000-8000-000000000001') = 600,
    'grants count toward lifetime credits';
  raise notice 'PASS grants apply once per reference and cannot be replayed for another user';
end $$;

do $$
declare r record;
begin
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 0, 'admin_grant', 'adm-0');
    raise exception 'FAIL: zero grant accepted';
  exception when sqlstate 'CR003' then null;
  end;
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', -10, 'admin_grant', 'adm-neg');
    raise exception 'FAIL: negative grant accepted';
  exception when sqlstate 'CR003' then null;
  end;
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'generation', 'adm-gen');
    raise exception 'FAIL: grant with a debit type accepted';
  exception when sqlstate 'CR005' then null;
  end;
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 10, 'initial_grant', 'adm-init');
    raise exception 'FAIL: initial grant outside initialization accepted';
  exception when sqlstate 'CR005' then null;
  end;
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 2000000000, 'admin_grant', 'adm-huge');
    raise exception 'FAIL: absurd grant accepted';
  exception when sqlstate 'CR003' then null;
  end;

  select * into r from public.deduct_credits('a1a1a1a1-0000-4000-8000-000000000001', 5,
    'adm-adjust-1', 'adjustment', 'Correction');
  assert r.applied and r.balance_after = 575, 'negative adjustment';
  raise notice 'PASS invalid grants are rejected; adjustments work in both directions';
end $$;

-- ------------------------------------------------------------ Ledger integrity
do $$
begin
  assert not exists (
    select 1
    from public.credit_balances b
    left join lateral (
      select coalesce(sum(t.amount), 0) as total,
             coalesce(sum(t.amount) filter (where t.amount > 0 and t.type <> 'refund'), 0) as granted
      from public.credit_transactions t where t.user_id = b.user_id
    ) l on true
    where b.balance <> l.total or b.lifetime_credits <> l.granted
  ), 'every balance equals the sum of its ledger';

  assert not exists (
    select 1 from public.credit_balances b
    where b.balance <> coalesce((
      select t.balance_after from public.credit_transactions t
      where t.user_id = b.user_id order by t.seq desc limit 1), 0)
  ), 'latest balance_after matches the balance';
  raise notice 'PASS balances always equal the sum of the ledger';
end $$;

-- Direct writes are rejected even for service_role (it bypasses RLS).
do $$
begin
  begin
    update public.credit_balances set balance = 999999
    where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
    raise exception 'FAIL: direct balance update';
  exception when sqlstate 'CR006' then null;
  end;
  begin
    insert into public.credit_balances (user_id, balance)
    values ('d4d4d4d4-0000-4000-8000-000000000004', 50);
    raise exception 'FAIL: inserted a balance with credits';
  exception when sqlstate 'CR006' then null;
  end;
  begin
    update public.credit_transactions set amount = 1000 where reference_id = 'job-1';
    raise exception 'FAIL: ledger entry updated';
  exception when sqlstate 'CR006' then null;
  end;
  begin
    delete from public.credit_transactions where reference_id = 'job-1';
    raise exception 'FAIL: ledger entry deleted';
  exception when sqlstate 'CR006' then null;
  end;
  begin
    delete from public.credit_balances where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
    raise exception 'FAIL: balance deleted';
  exception when sqlstate 'CR006' then null;
  end;
  begin
    insert into public.credit_transactions (user_id, amount, balance_after, type, reference_id)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 100, 100, 'admin_grant', 'sneaky');
    raise exception 'FAIL: ledger insert that bypasses the balance';
  exception when sqlstate 'CR006' then null;
  end;
  raise notice 'PASS direct writes to balances and the ledger are rejected';
end $$;

-- The app calls these RPCs through PostgREST with NAMED arguments. Mirror
-- lib/credits/service.ts exactly so renaming a parameter fails this suite.
do $$
declare r record;
begin
  select * into r from public.initialize_user_credits(
    p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_amount => 100);
  assert r.applied and r.balance_after = 100, 'initialize_user_credits(named)';

  select * into r from public.deduct_credits(
    p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_amount => 40,
    p_reference_id => 'named-job', p_type => 'generation',
    p_description => null, p_metadata => '{}'::jsonb);
  assert r.applied and r.balance_after = 60, 'deduct_credits(named)';

  select * into r from public.refund_credits(
    p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_reference_id => 'named-job',
    p_amount => null, p_description => null, p_metadata => '{}'::jsonb);
  assert r.applied and r.balance_after = 100, 'refund_credits(named)';

  select * into r from public.grant_credits(
    p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_amount => 25,
    p_type => 'admin_grant', p_reference_id => 'named-grant',
    p_description => null, p_metadata => '{}'::jsonb);
  assert r.applied and r.balance_after = 125, 'grant_credits(named)';

  -- Omitted optional arguments use their defaults (as PostgREST does).
  select * into r from public.deduct_credits(
    p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_amount => 5,
    p_reference_id => 'named-defaults');
  assert r.applied and r.balance_after = 120, 'deduct_credits(defaults)';
  raise notice 'PASS RPC named-argument contract matches the credit service';
end $$;

-- Metadata is capped by its JSON text size (matching the app's own cap).
do $$
declare r record;
begin
  -- ~4 KB of JSON text whose binary jsonb form is much larger: accepted.
  select * into r from public.deduct_credits(
    p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_amount => 1,
    p_reference_id => 'meta-ok',
    p_metadata => jsonb_build_object('ids', (select jsonb_agg(1) from generate_series(1, 2000))));
  assert r.applied, 'metadata within the text cap is accepted';

  begin
    perform public.deduct_credits(
      p_user_id => 'd4d4d4d4-0000-4000-8000-000000000004', p_amount => 1,
      p_reference_id => 'meta-too-big',
      p_metadata => jsonb_build_object('blob', repeat('x', 9000)));
    raise exception 'FAIL: oversized metadata accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS metadata size is enforced on its JSON text';
end $$;

reset role;
-- Even the table owner cannot drive a balance negative: the CHECK is the backstop.
do $$
begin
  perform set_config('credits.ledger_write', 'on', true);
  begin
    update public.credit_balances set balance = -1
    where user_id = 'a1a1a1a1-0000-4000-8000-000000000001';
    raise exception 'FAIL: negative balance stored';
  exception when check_violation then null;
  end;
  perform set_config('credits.ledger_write', 'off', true);
  raise notice 'PASS the database rejects negative balances';
end $$;

-- Give Bob some credits for the cross-user checks below.
set local role service_role;
select 1 from public.initialize_user_credits('b2b2b2b2-0000-4000-8000-000000000002', 100) \g /dev/null
select 1 from public.deduct_credits('b2b2b2b2-0000-4000-8000-000000000002', 10, 'bob-job-1') \g /dev/null


-- ---------------------------------------------------------------- RLS: Alice
reset role;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "a1a1a1a1-0000-4000-8000-000000000001", "role": "authenticated"}', true) \g /dev/null

do $$
begin
  assert (select count(*) from public.credit_balances) = 1, 'Alice sees only her balance';
  assert (select balance from public.credit_balances) = 575, 'Alice reads her own balance';
  assert (select count(*) from public.credit_transactions
          where user_id <> 'a1a1a1a1-0000-4000-8000-000000000001') = 0,
    'Alice cannot see other users'' transactions';
  assert (select count(*) from public.credit_transactions) > 0, 'Alice reads her own transactions';
  assert not exists (select 1 from public.credit_balances
                     where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'Alice cannot read Bob''s balance';
  raise notice 'PASS users read only their own balance and transactions';
end $$;

-- Internal idempotency keys and metadata are not readable by users.
do $$
begin
  perform id, amount, balance_after, type, description, created_at from public.credit_transactions;
  begin
    perform metadata from public.credit_transactions;
    raise exception 'FAIL: user read transaction metadata';
  exception when insufficient_privilege then null;
  end;
  begin
    perform reference_id from public.credit_transactions;
    raise exception 'FAIL: user read transaction reference ids';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot read internal metadata or reference ids';
end $$;

do $$
begin
  begin
    update public.credit_balances set balance = 1000000;
    raise exception 'FAIL: user updated a balance';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.credit_transactions (user_id, amount, balance_after, type, reference_id)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 1000, 1575, 'admin_grant', 'self-grant');
    raise exception 'FAIL: user inserted a transaction';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.credit_balances (user_id) values ('d4d4d4d4-0000-4000-8000-000000000004');
    raise exception 'FAIL: user inserted a balance';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.credit_transactions;
    raise exception 'FAIL: user deleted transactions';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot update balances or insert/delete transactions';
end $$;

do $$
begin
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 1000000, 'admin_grant', 'self');
    raise exception 'FAIL: user granted themselves credits';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.initialize_user_credits('a1a1a1a1-0000-4000-8000-000000000001', 1000000);
    raise exception 'FAIL: user ran initialization';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.refund_credits('a1a1a1a1-0000-4000-8000-000000000001', 'job-3');
    raise exception 'FAIL: user ran a refund';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.deduct_credits('b2b2b2b2-0000-4000-8000-000000000002', 90, 'grief');
    raise exception 'FAIL: user deducted another user''s credits';
  exception when insufficient_privilege then null;
  end;
  begin
    perform private.apply_credit_transaction('a1a1a1a1-0000-4000-8000-000000000001',
      1000000, 'admin_grant', 'private', null, '{}');
    raise exception 'FAIL: user called the internal function';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS users cannot call any credit mutation function';
end $$;


-- -------------------------------------------------------------- RLS: anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true) \g /dev/null

do $$
begin
  begin
    perform 1 from public.credit_balances;
    raise exception 'FAIL: anon read balances';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.credit_transactions;
    raise exception 'FAIL: anon read transactions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.grant_credits('a1a1a1a1-0000-4000-8000-000000000001', 1, 'admin_grant', 'anon');
    raise exception 'FAIL: anon granted credits';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to credits';
end $$;


-- --------------------------------------------------------- Account deletion
reset role;
delete from auth.users where id = 'b2b2b2b2-0000-4000-8000-000000000002';
do $$
begin
  assert not exists (select 1 from public.credit_balances
                     where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'deleting a user removes their balance';
  assert not exists (select 1 from public.credit_transactions
                     where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
    'deleting a user removes their ledger';
  raise notice 'PASS deleting an auth user cascades to credits';
end $$;

rollback;
