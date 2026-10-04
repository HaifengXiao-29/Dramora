-- Rate limit counters: atomic, bounded, server-only.
\set ON_ERROR_STOP on

do $$
begin
  assert public.consume_rate_limit('t_bucket', 'u:1', 2, 60) is true, 'first use counted';
  assert public.consume_rate_limit('t_bucket', 'u:1', 2, 60) is true, 'second use counted';
  assert public.consume_rate_limit('t_bucket', 'u:1', 2, 60) is false, 'third use refused at the limit';
  assert public.consume_rate_limit('t_bucket', 'u:2', 2, 60) is true, 'subjects are counted separately';
  assert public.consume_rate_limit('t_other', 'u:1', 2, 60) is true, 'buckets are counted separately';
  assert public.consume_rate_limit('t_bucket', 'u:3', 2, 60, 3) is false, 'a cost above the limit is refused';
  assert public.consume_rate_limit('t_bucket', 'u:3', 0, 60) is false, 'a zero limit refuses';
  assert (select count from public.rate_limit_counters where bucket = 't_bucket' and subject = 'u:1') = 2,
    'a refused use is not counted';
  raise notice 'PASS consume_rate_limit counts within the limit and refuses beyond it';
end $$;

select public.rate_limit_used('t_bucket', 'u:1', 60) = 2 as used_two \gset
\if :used_two
  \echo '  PASS rate_limit_used reports the window''s uses'
\else
  \echo 'FAIL rate_limit_used'
  select 1/0;
\endif

do $$
begin
  insert into public.rate_limit_counters (bucket, subject, window_start, count)
  values ('t_old', 'u:1', now() - interval '3 days', 1);
  assert public.prune_rate_limits() >= 1, 'old windows are pruned';
  assert not exists (select 1 from public.rate_limit_counters where bucket = 't_old'), 'nothing old remains';
  raise notice 'PASS prune_rate_limits deletes windows older than two days';
end $$;

do $$
begin
  begin
    insert into public.rate_limit_counters (bucket, subject, window_start, count) values ('Bad Bucket', 'u:1', now(), 1);
    raise exception 'FAIL: malformed bucket accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS buckets are validated';
end $$;

-- No access for app users.
set role authenticated;
do $$
begin
  begin
    perform public.consume_rate_limit('t_bucket', 'u:9', 2, 60);
    raise exception 'FAIL: authenticated can consume';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.rate_limit_counters;
    raise exception 'FAIL: authenticated can read counters';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS rate limits are server-only';
end $$;
reset role;
set role anon;
do $$
begin
  begin
    perform public.rate_limit_used('t_bucket', 'u:1', 60);
    raise exception 'FAIL: anon can read usage';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS anonymous role has no access to rate limits';
end $$;
reset role;
