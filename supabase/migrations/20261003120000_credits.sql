-- =============================================================================
-- Milestone 3 — Credits
--
-- A per-user credit balance plus an append-only ledger of every change.
--
-- Invariants enforced by the database (not by application code):
--   * A balance can never be negative            (CHECK on credit_balances)
--   * Every balance change has a ledger entry      (guard trigger + functions)
--   * Ledger entries are immutable                 (trigger; no UPDATE/DELETE)
--   * The same (type, reference_id) applies once   (unique index; idempotency)
--   * Concurrent operations for a user serialize   (row lock in the function)
--   * Only trusted server code (service_role) can change credits
--
-- Application code calls the public RPC wrappers below through the service-role
-- client in lib/credits/service.ts. Signed-in users may only READ their own
-- balance and ledger (RLS).
-- =============================================================================


-- Private schema: not exposed through the Supabase API (PostgREST only serves
-- `public`), so the internal mutation function cannot be called directly.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;


-- -----------------------------------------------------------------------------
-- credit_balances: one row per user.
-- -----------------------------------------------------------------------------

create table public.credit_balances (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null unique references auth.users (id) on delete cascade,
  balance          bigint not null default 0 check (balance >= 0),
  -- Total credits ever granted (excludes refunds and debits).
  lifetime_credits bigint not null default 0 check (lifetime_credits >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

comment on table public.credit_balances is
  'Current credit balance per user. Changed only by private.apply_credit_transaction.';

create trigger credit_balances_set_updated_at
  before update on public.credit_balances
  for each row execute function public.set_updated_at();


-- -----------------------------------------------------------------------------
-- credit_transactions: the append-only ledger.
-- -----------------------------------------------------------------------------

create table public.credit_transactions (
  id            uuid primary key default gen_random_uuid(),
  -- Monotonic insertion order; used for stable cursor pagination.
  seq           bigint generated always as identity unique,
  user_id       uuid not null references auth.users (id) on delete cascade,
  -- Positive = credits added, negative = credits consumed. Never zero.
  amount        integer not null check (amount <> 0 and abs(amount) <= 1000000000),
  balance_after bigint not null check (balance_after >= 0),
  type          text not null check (
                  type in ('initial_grant', 'purchase', 'subscription_grant',
                           'generation', 'refund', 'admin_grant', 'adjustment')
                ),
  description   text check (description is null or char_length(description) <= 500),
  -- Idempotency key, e.g. a generation job id, Stripe event id or admin action id.
  reference_id  text not null check (char_length(reference_id) between 1 and 200),
  -- Size is measured as JSON text, like the app's cap in lib/config/credits.ts
  -- (binary jsonb size can be several times larger and would disagree).
  metadata      jsonb not null default '{}'::jsonb check (
                  jsonb_typeof(metadata) = 'object' and octet_length(metadata::text) <= 8192
                ),
  created_at    timestamptz not null default now(),

  -- Direction must match the transaction type.
  constraint credit_transactions_amount_sign check (
    case type
      when 'generation' then amount < 0
      when 'adjustment' then true
      else amount > 0
    end
  )
);

comment on table public.credit_transactions is
  'Append-only credit ledger. Rows are written by private.apply_credit_transaction only.';
comment on column public.credit_transactions.reference_id is
  'Idempotency key. Unique per type: the same operation can never apply twice.';

-- Idempotency: one effect per (type, reference). A refund shares its reference
-- with the generation it refunds, but has a different type.
create unique index credit_transactions_type_reference_key
  on public.credit_transactions (type, reference_id);

-- History queries: a user's ledger, newest first.
create index credit_transactions_user_id_seq_idx
  on public.credit_transactions (user_id, seq desc);


-- -----------------------------------------------------------------------------
-- Integrity triggers
-- -----------------------------------------------------------------------------

-- Balances and ledger rows may only be written inside
-- private.apply_credit_transaction, which sets a transaction-local flag. The
-- one exception is creating an empty (zero) balance row. This makes a direct
-- `update credit_balances …` or `insert into credit_transactions …` fail even
-- for service_role, so the balance and the ledger can never drift apart.
create or replace function private.require_ledger_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('credits.ledger_write', true), '') = 'on' then
    return new;
  end if;

  -- Nested IFs: PL/pgSQL does not guarantee AND short-circuits, and
  -- credit_transactions rows have no balance column.
  if tg_table_name = 'credit_balances' and tg_op = 'INSERT' then
    if new.balance = 0 and new.lifetime_credits = 0 then
      return new;
    end if;
  end if;

  raise exception 'credits can only change through the credit functions'
    using errcode = 'CR006';
end;
$$;

create trigger credit_balances_require_ledger_write
  before insert or update on public.credit_balances
  for each row execute function private.require_ledger_write();

create trigger credit_transactions_require_ledger_write
  before insert on public.credit_transactions
  for each row execute function private.require_ledger_write();

-- Ledger rows are immutable. Deletion is allowed only as part of deleting the
-- owning auth user (ON DELETE CASCADE), never on its own.
create or replace function private.guard_credit_row_delete_or_update()
returns trigger
language plpgsql
security definer -- must read auth.users regardless of the caller's privileges
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'credit ledger entries are immutable' using errcode = 'CR006';
  end if;

  if exists (select 1 from auth.users where id = old.user_id) then
    raise exception 'credit records cannot be deleted' using errcode = 'CR006';
  end if;

  return old;
end;
$$;

create trigger credit_transactions_immutable
  before update or delete on public.credit_transactions
  for each row execute function private.guard_credit_row_delete_or_update();

create trigger credit_balances_no_delete
  before delete on public.credit_balances
  for each row execute function private.guard_credit_row_delete_or_update();


-- -----------------------------------------------------------------------------
-- Row Level Security: users can read their own credits; nobody but trusted
-- server code (through the functions below) can write.
-- -----------------------------------------------------------------------------

alter table public.credit_balances enable row level security;
alter table public.credit_transactions enable row level security;

revoke all on table public.credit_balances from anon, authenticated;
revoke all on table public.credit_transactions from anon, authenticated;
grant select on table public.credit_balances to authenticated;
-- Owners see what the app shows; internal idempotency keys and metadata stay
-- server-side (column-level privilege).
grant select (id, seq, user_id, amount, balance_after, type, description, created_at)
  on table public.credit_transactions to authenticated;

create policy "Users can view their own credit balance"
  on public.credit_balances for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can view their own credit transactions"
  on public.credit_transactions for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- No INSERT/UPDATE/DELETE policies: with RLS enabled those are denied for
-- every role except table owners and roles with BYPASSRLS (service_role).


-- -----------------------------------------------------------------------------
-- Core operation (internal). Every credit change goes through here.
--
-- Atomic and idempotent:
--   1. Ensure the user's balance row exists, then lock it (FOR UPDATE). All
--      operations for the same user serialize on this lock, so two concurrent
--      deductions can never both pass the balance check.
--   2. If a transaction with the same (type, reference_id) exists, return it
--      unchanged (applied = false) — or fail if it belongs to another user or
--      has a different amount (CR002).
--   3. Reject operations that would make the balance negative (CR001). The
--      CHECK constraint is the final backstop.
--   4. Insert the ledger row and update the balance in the same transaction.
--
-- Error codes (SQLSTATE): CR001 insufficient credits, CR002 reference already
-- used with different parameters, CR003 invalid amount, CR004 refund not
-- allowed, CR005 invalid argument, CR006 direct write to protected table.
-- -----------------------------------------------------------------------------

create or replace function private.apply_credit_transaction(
  p_user_id      uuid,
  p_amount       integer,
  p_type         text,
  p_reference_id text,
  p_description  text,
  p_metadata     jsonb
)
returns table (
  transaction_id uuid,
  amount         integer,
  balance_after  bigint,
  applied        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance  public.credit_balances%rowtype;
  v_existing public.credit_transactions%rowtype;
  v_new      bigint;
  v_tx_id    uuid;
begin
  if p_user_id is null then
    raise exception 'user id is required' using errcode = 'CR005';
  end if;
  if p_amount is null or p_amount = 0 or abs(p_amount) > 1000000000 then
    raise exception 'invalid credit amount' using errcode = 'CR003';
  end if;
  if p_reference_id is null or char_length(p_reference_id) not between 1 and 200 then
    raise exception 'reference id is required (1-200 characters)' using errcode = 'CR005';
  end if;

  -- 1. Create (at zero) and lock the balance row.
  insert into public.credit_balances (user_id) values (p_user_id)
  on conflict (user_id) do nothing;

  select * into v_balance
  from public.credit_balances
  where user_id = p_user_id
  for update;

  -- 2. Idempotency: the same operation never applies twice.
  select * into v_existing
  from public.credit_transactions
  where type = p_type and reference_id = p_reference_id;

  if found then
    if v_existing.user_id <> p_user_id or v_existing.amount <> p_amount then
      raise exception 'reference % was already used for a different credit operation', p_reference_id
        using errcode = 'CR002';
    end if;
    return query select v_existing.id, v_existing.amount, v_existing.balance_after, false;
    return;
  end if;

  -- 3. Never go negative.
  v_new := v_balance.balance + p_amount;
  if v_new < 0 then
    raise exception 'insufficient credits' using errcode = 'CR001';
  end if;

  -- 4. Write ledger + balance atomically.
  perform set_config('credits.ledger_write', 'on', true);

  insert into public.credit_transactions
    (user_id, amount, balance_after, type, description, reference_id, metadata)
  values
    (p_user_id, p_amount, v_new, p_type, nullif(btrim(p_description), ''),
     p_reference_id, coalesce(p_metadata, '{}'::jsonb))
  returning id into v_tx_id;

  update public.credit_balances
  set balance = v_new,
      lifetime_credits = lifetime_credits
        + case when p_amount > 0 and p_type <> 'refund' then p_amount else 0 end
  where user_id = p_user_id;

  perform set_config('credits.ledger_write', 'off', true);

  return query select v_tx_id, p_amount, v_new, true;
end;
$$;

revoke all on function private.apply_credit_transaction(uuid, integer, text, text, text, jsonb)
  from public, anon, authenticated, service_role;


-- -----------------------------------------------------------------------------
-- Public RPCs — callable by service_role only (trusted server code).
-- -----------------------------------------------------------------------------

-- Ensures a balance row exists and grants the signup credits exactly once.
-- The amount comes from application config (lib/config/credits.ts). Safe to
-- call repeatedly and concurrently: the initial grant uses a per-user
-- reference, so only the first call applies.
create or replace function public.initialize_user_credits(
  p_user_id uuid,
  p_amount  integer
)
returns table (
  transaction_id uuid,
  amount         integer,
  balance_after  bigint,
  applied        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_amount is null or p_amount < 0 then
    raise exception 'invalid credit amount' using errcode = 'CR003';
  end if;

  if p_amount = 0 then
    -- Free credits disabled: just make sure the balance row exists.
    insert into public.credit_balances (user_id) values (p_user_id)
    on conflict (user_id) do nothing;
    return query
      select null::uuid, 0, b.balance, false
      from public.credit_balances b where b.user_id = p_user_id;
    return;
  end if;

  return query
    select * from private.apply_credit_transaction(
      p_user_id, p_amount, 'initial_grant', 'initial_grant:' || p_user_id::text,
      'Welcome credits', '{}'::jsonb
    );
end;
$$;

-- Adds credits (subscription periods, purchases, admin grants, adjustments).
create or replace function public.grant_credits(
  p_user_id      uuid,
  p_amount       integer,
  p_type         text,
  p_reference_id text,
  p_description  text default null,
  p_metadata     jsonb default '{}'::jsonb
)
returns table (
  transaction_id uuid,
  amount         integer,
  balance_after  bigint,
  applied        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_type is null or p_type not in ('purchase', 'subscription_grant', 'admin_grant', 'adjustment') then
    raise exception 'invalid grant type: %', p_type using errcode = 'CR005';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'grant amount must be positive' using errcode = 'CR003';
  end if;

  return query
    select * from private.apply_credit_transaction(
      p_user_id, p_amount, p_type, p_reference_id, p_description, p_metadata
    );
end;
$$;

-- Consumes credits atomically. Fails with CR001 if the balance is too low;
-- nothing is written in that case. p_amount is the positive cost.
create or replace function public.deduct_credits(
  p_user_id      uuid,
  p_amount       integer,
  p_reference_id text,
  p_type         text default 'generation',
  p_description  text default null,
  p_metadata     jsonb default '{}'::jsonb
)
returns table (
  transaction_id uuid,
  amount         integer,
  balance_after  bigint,
  applied        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_type is null or p_type not in ('generation', 'adjustment') then
    raise exception 'invalid deduction type: %', p_type using errcode = 'CR005';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'deduction amount must be positive' using errcode = 'CR003';
  end if;

  return query
    select * from private.apply_credit_transaction(
      p_user_id, -p_amount, p_type, p_reference_id, p_description, p_metadata
    );
end;
$$;

-- Refunds a generation charge, identified by the reference it was charged
-- with. Refunds at most the charged amount (default: all of it) and at most
-- once per reference.
create or replace function public.refund_credits(
  p_user_id      uuid,
  p_reference_id text,
  p_amount       integer default null,
  p_description  text default null,
  p_metadata     jsonb default '{}'::jsonb
)
returns table (
  transaction_id uuid,
  amount         integer,
  balance_after  bigint,
  applied        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_charge public.credit_transactions%rowtype;
  v_amount integer;
begin
  select * into v_charge
  from public.credit_transactions t
  where t.type = 'generation' and t.reference_id = p_reference_id and t.user_id = p_user_id;

  if not found then
    raise exception 'no generation charge found for reference %', p_reference_id
      using errcode = 'CR004';
  end if;

  v_amount := coalesce(p_amount, -v_charge.amount);
  if v_amount <= 0 or v_amount > -v_charge.amount then
    raise exception 'refund must be between 1 and the charged amount (%)', -v_charge.amount
      using errcode = 'CR004';
  end if;

  return query
    select * from private.apply_credit_transaction(
      p_user_id, v_amount, 'refund', p_reference_id,
      coalesce(p_description, 'Refund'), p_metadata
    );
end;
$$;

-- Only trusted server code may call these. (Supabase grants EXECUTE on new
-- public functions to anon/authenticated by default; revoke it explicitly.)
revoke all on function public.initialize_user_credits(uuid, integer) from public, anon, authenticated;
revoke all on function public.grant_credits(uuid, integer, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.deduct_credits(uuid, integer, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.refund_credits(uuid, text, integer, text, jsonb) from public, anon, authenticated;

grant execute on function public.initialize_user_credits(uuid, integer) to service_role;
grant execute on function public.grant_credits(uuid, integer, text, text, text, jsonb) to service_role;
grant execute on function public.deduct_credits(uuid, integer, text, text, text, jsonb) to service_role;
grant execute on function public.refund_credits(uuid, text, integer, text, jsonb) to service_role;

revoke all on function private.require_ledger_write() from public, anon, authenticated;
revoke all on function private.guard_credit_row_delete_or_update() from public, anon, authenticated;
