create type public.app_role as enum ('admin', 'user');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  role public.app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;

create policy "Users read own roles" on public.user_roles
  for select to authenticated using (user_id = (select auth.uid()));

-- profiles (id is the sign-in user id)
create table public.profiles (
  id uuid primary key,
  full_name text,
  email text,
  avatar_url text,
  created_at timestamptz not null default now()
);
grant select on public.profiles to authenticated;
grant update (full_name, avatar_url) on public.profiles to authenticated;
grant all on public.profiles to service_role;
alter table public.profiles enable row level security;
create policy "Read own profile or admin" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select public.has_role((select auth.uid()), 'admin')));
create policy "Update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- plans
create table public.plans (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null default '',
  price integer not null default 0,
  currency text not null default 'INR',
  billing_interval text not null default 'none' check (billing_interval in ('none', 'month', 'one_time')),
  credits_per_period integer not null default 0,
  features jsonb not null default '[]'::jsonb,
  is_highlighted boolean not null default false,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  razorpay_plan_id text
);
grant select on public.plans to anon, authenticated;
grant all on public.plans to service_role;
alter table public.plans enable row level security;
create policy "Anyone reads active plans" on public.plans
  for select to anon, authenticated using (is_active);

-- adjustable limits
create table public.app_settings (
  key text primary key,
  value integer not null,
  label text not null default ''
);
grant select on public.app_settings to anon, authenticated;
grant all on public.app_settings to service_role;
alter table public.app_settings enable row level security;
create policy "Anyone reads settings" on public.app_settings
  for select to anon, authenticated using (true);

-- credits
create table public.user_credits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique,
  available_credits integer not null default 0 check (available_credits >= 0),
  daily_free_used integer not null default 0 check (daily_free_used >= 0),
  daily_free_date date not null default (now() at time zone 'utc')::date,
  updated_at timestamptz not null default now()
);
grant select on public.user_credits to authenticated;
grant all on public.user_credits to service_role;
alter table public.user_credits enable row level security;
create policy "Read own credits" on public.user_credits
  for select to authenticated using (user_id = (select auth.uid()));

create table public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  amount integer not null,
  transaction_type text not null,
  reference_id text,
  description text not null default '',
  created_at timestamptz not null default now()
);
create index credit_transactions_user_idx on public.credit_transactions (user_id, created_at desc);
create unique index credit_transactions_once_idx on public.credit_transactions (transaction_type, reference_id) where reference_id is not null;
grant select on public.credit_transactions to authenticated;
grant all on public.credit_transactions to service_role;
alter table public.credit_transactions enable row level security;
create policy "Read own credit history" on public.credit_transactions
  for select to authenticated using (user_id = (select auth.uid()));

-- processing jobs (metadata only, never image data)
create table public.processing_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  guest_key text,
  original_filename text not null,
  temporary_result_path text,
  status text not null default 'processing' check (status in ('processing', 'succeeded', 'failed')),
  credit_source text not null check (credit_source in ('daily_free', 'credits', 'guest')),
  processing_time integer,
  error_message text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz
);
create index processing_jobs_user_idx on public.processing_jobs (user_id, created_at desc);
create index processing_jobs_status_idx on public.processing_jobs (status, created_at);
create index processing_jobs_expiry_idx on public.processing_jobs (expires_at) where temporary_result_path is not null;
grant select on public.processing_jobs to authenticated;
grant all on public.processing_jobs to service_role;
alter table public.processing_jobs enable row level security;
create policy "Read own jobs" on public.processing_jobs
  for select to authenticated using (user_id = (select auth.uid()));

-- subscriptions and payments
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  plan_id uuid not null references public.plans(id),
  razorpay_subscription_id text unique,
  status text not null default 'created',
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now()
);
create index subscriptions_user_idx on public.subscriptions (user_id, created_at desc);
create index subscriptions_plan_idx on public.subscriptions (plan_id);
grant select on public.subscriptions to authenticated;
grant all on public.subscriptions to service_role;
alter table public.subscriptions enable row level security;
create policy "Read own subscriptions" on public.subscriptions
  for select to authenticated using (user_id = (select auth.uid()));

create table public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  plan_id uuid references public.plans(id),
  razorpay_payment_id text,
  razorpay_order_id text unique,
  amount integer not null,
  currency text not null default 'INR',
  payment_status text not null default 'pending',
  created_at timestamptz not null default now()
);
create index payment_transactions_user_idx on public.payment_transactions (user_id, created_at desc);
create index payment_transactions_plan_idx on public.payment_transactions (plan_id);
grant select on public.payment_transactions to authenticated;
grant all on public.payment_transactions to service_role;
alter table public.payment_transactions enable row level security;
create policy "Read own payments" on public.payment_transactions
  for select to authenticated using (user_id = (select auth.uid()));

-- guest allowance counter (server only)
create table public.guest_usage (
  guest_key text not null,
  usage_date date not null,
  used integer not null default 0,
  primary key (guest_key, usage_date)
);
grant all on public.guest_usage to service_role;
alter table public.guest_usage enable row level security;

-- ---------- server-only functions ----------
create or replace function public.setting_value(_key text, _fallback integer)
returns integer language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.app_settings where key = _key), _fallback)
$$;

create or replace function public.ensure_user(_user_id uuid, _email text, _name text, _avatar text)
returns void language plpgsql security definer set search_path = public as $$
declare _bonus integer; _created boolean := false;
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (_user_id, _email, _name, _avatar)
  on conflict (id) do update set email = coalesce(excluded.email, public.profiles.email);

  _bonus := public.setting_value('signup_bonus_credits', 0);
  insert into public.user_credits (user_id, available_credits) values (_user_id, _bonus)
  on conflict (user_id) do nothing;
  get diagnostics _created = row_count;
  if _created and _bonus > 0 then
    insert into public.credit_transactions (user_id, amount, transaction_type, reference_id, description)
    values (_user_id, _bonus, 'signup_bonus', _user_id::text, 'Welcome credits')
    on conflict do nothing;
  end if;
end $$;

-- returns a held credit when a job failed or was abandoned
create or replace function public.fail_job(_job_id uuid, _error text)
returns boolean language plpgsql security definer set search_path = public as $$
declare _job public.processing_jobs;
begin
  update public.processing_jobs
     set status = 'failed', error_message = left(_error, 500), completed_at = now()
   where id = _job_id and status = 'processing'
   returning * into _job;
  if not found then return false; end if;

  if _job.credit_source = 'credits' then
    update public.user_credits set available_credits = available_credits + 1, updated_at = now()
     where user_id = _job.user_id;
  elsif _job.credit_source = 'daily_free' then
    update public.user_credits set daily_free_used = greatest(daily_free_used - 1, 0), updated_at = now()
     where user_id = _job.user_id and daily_free_date = (_job.created_at at time zone 'utc')::date;
  elsif _job.credit_source = 'guest' then
    update public.guest_usage set used = greatest(used - 1, 0)
     where guest_key = _job.guest_key and usage_date = (_job.created_at at time zone 'utc')::date;
  end if;
  return true;
end $$;

-- holds one credit (or one free / guest use) and opens a job
create or replace function public.begin_job(_user_id uuid, _guest_key text, _filename text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  _today date := (now() at time zone 'utc')::date;
  _credits public.user_credits;
  _source text;
  _job_id uuid;
  _stale record;
  _limit integer;
  _used integer;
begin
  if _user_id is not null then
    insert into public.user_credits (user_id) values (_user_id) on conflict (user_id) do nothing;
    select * into _credits from public.user_credits where user_id = _user_id for update;

    for _stale in select id from public.processing_jobs
      where user_id = _user_id and status = 'processing' and created_at < now() - interval '10 minutes'
    loop
      perform public.fail_job(_stale.id, 'Processing timed out');
    end loop;
    if exists (select 1 from public.processing_jobs where user_id = _user_id and status = 'processing') then
      return jsonb_build_object('ok', false, 'reason', 'already_processing');
    end if;
    select * into _credits from public.user_credits where user_id = _user_id;

    if _credits.daily_free_date <> _today then
      update public.user_credits set daily_free_used = 0, daily_free_date = _today where user_id = _user_id;
      _credits.daily_free_used := 0;
    end if;

    _limit := public.setting_value('free_daily_limit', 0);
    if _credits.daily_free_used < _limit then
      update public.user_credits set daily_free_used = daily_free_used + 1, updated_at = now() where user_id = _user_id;
      _source := 'daily_free';
    elsif _credits.available_credits > 0 then
      update public.user_credits set available_credits = available_credits - 1, updated_at = now() where user_id = _user_id;
      _source := 'credits';
    else
      return jsonb_build_object('ok', false, 'reason', 'insufficient_credits');
    end if;
  else
    if _guest_key is null then
      return jsonb_build_object('ok', false, 'reason', 'guest_limit');
    end if;
    for _stale in select id from public.processing_jobs
      where guest_key = _guest_key and status = 'processing' and created_at < now() - interval '10 minutes'
    loop
      perform public.fail_job(_stale.id, 'Processing timed out');
    end loop;
    _limit := public.setting_value('guest_daily_limit', 0);
    insert into public.guest_usage (guest_key, usage_date, used) values (_guest_key, _today, 0)
    on conflict do nothing;
    update public.guest_usage set used = used + 1
     where guest_key = _guest_key and usage_date = _today and used < _limit
     returning used into _used;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'guest_limit');
    end if;
    _source := 'guest';
  end if;

  insert into public.processing_jobs (user_id, guest_key, original_filename, credit_source)
  values (_user_id, case when _user_id is null then _guest_key end, left(_filename, 200), _source)
  returning id into _job_id;
  return jsonb_build_object('ok', true, 'job_id', _job_id, 'source', _source);
end $$;

-- marks a job done; the held credit becomes a recorded charge exactly once
create or replace function public.complete_job(_job_id uuid, _result_path text, _processing_ms integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare _job public.processing_jobs;
begin
  update public.processing_jobs
     set status = 'succeeded', temporary_result_path = _result_path, processing_time = _processing_ms,
         completed_at = now(),
         expires_at = now() + make_interval(hours => public.setting_value('result_retention_hours', 24))
   where id = _job_id and status = 'processing'
   returning * into _job;
  if not found then return false; end if;
  if _job.user_id is not null then
    insert into public.credit_transactions (user_id, amount, transaction_type, reference_id, description)
    values (_job.user_id, case when _job.credit_source = 'credits' then -1 else 0 end, 'usage', _job.id::text,
            case when _job.credit_source = 'credits' then 'Background removal' else 'Background removal (free daily)' end)
    on conflict do nothing;
  end if;
  return true;
end $$;

-- adds (or removes) credits once per reference
create or replace function public.add_credits(_user_id uuid, _amount integer, _type text, _reference text, _description text)
returns boolean language plpgsql security definer set search_path = public as $$
declare _inserted integer;
begin
  insert into public.credit_transactions (user_id, amount, transaction_type, reference_id, description)
  values (_user_id, _amount, _type, _reference, coalesce(_description, ''))
  on conflict do nothing;
  get diagnostics _inserted = row_count;
  if _inserted = 0 then return false; end if;
  insert into public.user_credits (user_id, available_credits) values (_user_id, greatest(_amount, 0))
  on conflict (user_id) do update
    set available_credits = greatest(public.user_credits.available_credits + _amount, 0), updated_at = now();
  return true;
end $$;

create or replace function public.admin_stats()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'succeeded', (select count(*) from public.processing_jobs where status = 'succeeded'),
    'failed', (select count(*) from public.processing_jobs where status = 'failed'),
    'processing', (select count(*) from public.processing_jobs where status = 'processing'),
    'jobs_24h', (select count(*) from public.processing_jobs where created_at > now() - interval '24 hours'),
    'failed_24h', (select count(*) from public.processing_jobs where status = 'failed' and created_at > now() - interval '24 hours'),
    'guest_jobs', (select count(*) from public.processing_jobs where status = 'succeeded' and user_id is null),
    'active_subscriptions', (select count(*) from public.subscriptions where status = 'active'),
    'revenue', (select coalesce(sum(amount), 0) from public.payment_transactions where payment_status = 'paid'),
    'credits_used', (select coalesce(-sum(amount), 0) from public.credit_transactions where transaction_type = 'usage'),
    'credits_outstanding', (select coalesce(sum(available_credits), 0) from public.user_credits)
  )
$$;

revoke execute on function public.setting_value(text, integer) from public, anon, authenticated;
revoke execute on function public.ensure_user(uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.fail_job(uuid, text) from public, anon, authenticated;
revoke execute on function public.begin_job(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.complete_job(uuid, text, integer) from public, anon, authenticated;
revoke execute on function public.add_credits(uuid, integer, text, text, text) from public, anon, authenticated;
revoke execute on function public.admin_stats() from public, anon, authenticated;
grant execute on function public.setting_value(text, integer) to service_role;
grant execute on function public.ensure_user(uuid, text, text, text) to service_role;
grant execute on function public.fail_job(uuid, text) to service_role;
grant execute on function public.begin_job(uuid, text, text) to service_role;
grant execute on function public.complete_job(uuid, text, integer) to service_role;
grant execute on function public.add_credits(uuid, integer, text, text, text) to service_role;
grant execute on function public.admin_stats() to service_role;

-- starting values (all editable from the admin page)
insert into public.app_settings (key, value, label) values
  ('free_daily_limit', 3, 'Free removals per member, per day'),
  ('guest_daily_limit', 2, 'Free tries per visitor, per day'),
  ('signup_bonus_credits', 5, 'Bonus credits for new members'),
  ('result_retention_hours', 24, 'Hours a finished image stays downloadable');

insert into public.plans (slug, name, description, price, billing_interval, credits_per_period, features, is_highlighted, sort_order) values
  ('free', 'Free', 'Try BgBae AI every day at no cost.', 0, 'none', 0,
   '["Free background removals every day","Standard AI processing","Transparent PNG downloads","All core features"]'::jsonb, false, 1),
  ('pro', 'Pro', 'For creators and sellers who edit images every week.', 49900, 'month', 300,
   '["300 credits every month","Priority processing where supported","Processing history","Transparent PNG downloads"]'::jsonb, true, 2),
  ('business', 'Business', 'For teams and agencies with high volumes.', 199900, 'month', 1500,
   '["1,500 credits every month","Business usage","Processing history","API access available on request"]'::jsonb, false, 3),
  ('pack-50', '50 credits', 'One-time pack. No subscription.', 19900, 'one_time', 50,
   '["50 credits, used only on successful images","No recurring charge","Credits never expire"]'::jsonb, false, 4),
  ('pack-200', '200 credits', 'One-time pack. No subscription.', 59900, 'one_time', 200,
   '["200 credits, used only on successful images","No recurring charge","Credits never expire"]'::jsonb, false, 5);