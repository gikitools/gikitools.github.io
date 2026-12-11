-- ============ Hamrah update: phone alerts for new posts (12 Dec) ============
-- Safe to run more than once. Run fixes-dec12.sql first.

-- each post is announced once
alter table public.ads add column if not exists notified boolean not null default false;
update public.ads set notified = true
 where notified = false and created_at < now() - interval '10 minutes';

-- phones that turned alerts on
create table if not exists public.push_subs (
  endpoint   text primary key check (char_length(endpoint) <= 1000),
  p256dh     text not null check (char_length(p256dh) <= 200),
  auth       text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;

-- the alert sender's keys (made automatically the first time it runs).
-- Nobody can read this table from the app.
create table if not exists public.push_keys (
  id         int primary key check (id = 1),
  public_key text not null,
  keys       jsonb not null
);
alter table public.push_keys enable row level security;

-- turn alerts on: only real push services are accepted
create or replace function public.save_push(p_endpoint text, p_p256dh text, p_auth text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/' then
    raise exception 'Alerts are not supported on this browser.';
  end if;
  if (select count(*) from push_subs) >= 5000
     and not exists (select 1 from push_subs where endpoint = p_endpoint) then
    raise exception 'Alerts are full right now. Try again later.';
  end if;
  insert into push_subs (endpoint, p256dh, auth) values (p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth;
  return true;
end $$;

-- turn alerts off
create or replace function public.drop_push(p_endpoint text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  delete from push_subs where endpoint = p_endpoint;
  return true;
end $$;

grant execute on function public.save_push to anon, authenticated;
grant execute on function public.drop_push to anon, authenticated;

select 'Alerts ready' as status;
