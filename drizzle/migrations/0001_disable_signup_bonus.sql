-- New accounts receive no signup credit. Existing balances and ledger rows
-- remain untouched: the credit row insert is still guarded by ON CONFLICT.
update public.app_settings
   set value = 0,
       label = 'Legacy signup credits (new grants disabled)'
 where key = 'signup_bonus_credits';

create or replace function public.ensure_user(_user_id uuid, _email text, _name text, _avatar text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (_user_id, _email, _name, _avatar)
  on conflict (id) do update set email = coalesce(excluded.email, public.profiles.email);

  insert into public.user_credits (user_id, available_credits)
  values (_user_id, 0)
  on conflict (user_id) do nothing;
end $$;
