-- =============================================================================
-- LOCAL DEVELOPMENT SEED — runs only on the local Supabase stack
-- (`npx supabase start` / `npx supabase db reset`). It is NOT applied by
-- `supabase db push`, so these accounts never exist in hosted projects.
--
-- Test accounts (local only, randomly generated test passwords):
--   alice@dramora.test  /  dprD5qCQI8saMvUG
--   bob@dramora.test    /  zcRPcKoMckuLgRnb
--
-- Two users so you can verify that one user cannot see the other's projects.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
values
  ('00000000-0000-0000-0000-000000000000', 'a1a1a1a1-0000-4000-8000-000000000001',
   'authenticated', 'authenticated', 'alice@dramora.test',
   extensions.crypt('dprD5qCQI8saMvUG', extensions.gen_salt('bf')), now(),
   '{"provider": "email", "providers": ["email"]}', '{"display_name": "Alice"}',
   now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', 'b2b2b2b2-0000-4000-8000-000000000002',
   'authenticated', 'authenticated', 'bob@dramora.test',
   extensions.crypt('zcRPcKoMckuLgRnb', extensions.gen_salt('bf')), now(),
   '{"provider": "email", "providers": ["email"]}', '{"display_name": "Bob"}',
   now(), now(), '', '', '', '');

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
)
select gen_random_uuid(), u.id, u.id::text, 'email',
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       now(), now(), now()
from auth.users u
where u.email in ('alice@dramora.test', 'bob@dramora.test');

-- Sample project for Alice (profiles are created by the signup trigger).
insert into public.projects (user_id, name, description, genre, status)
values (
  'a1a1a1a1-0000-4000-8000-000000000001',
  'The Forged Wedding',
  'A bride discovers her divorce papers were forged by someone close to her.',
  'revenge',
  'in_progress'
);
