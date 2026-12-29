-- Ver.8.7: apply only when the release is approved. The confirmed registrar is required.
begin;
create schema ver87_admin;
revoke all on schema ver87_admin from public, anon, authenticated;
create table ver87_admin.registrars (
  auth_user_id uuid primary key references auth.users(id) on delete cascade
);
do $$
begin
  insert into ver87_admin.registrars
  select id from auth.users
  where lower(email) = 'sysadmin@shift-management.internal' and email_confirmed_at is not null;
  if (select count(*) from ver87_admin.registrars) <> 1 then
    raise exception 'Set up exactly one confirmed system administrator registrar first';
  end if;
end;
$$;

create function public.ver87_can_register_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from ver87_admin.registrars where auth_user_id = auth.uid());
$$;
revoke all on function public.ver87_can_register_admin() from public, anon, authenticated;
grant execute on function public.ver87_can_register_admin() to authenticated;

alter table public.employees
  add column ver87_auth_user_id uuid unique references auth.users(id) on delete cascade,
  add constraint ver87_admin_employee_shape check (
    ver87_auth_user_id is null or (
      ver87_auth_user_id = id and department_id is null
      and admin_type is not distinct from 'system_admin'
      and lower(email) like '%@ver87-admin.invalid'
    )
  );

-- The technical email marks service-managed records, which must not be editable
-- via the legacy employee registration/update/delete APIs.
create function ver87_admin.guard_employee()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then
    if (tg_op <> 'INSERT' and (old.ver87_auth_user_id is not null or lower(old.email) like '%@ver87-admin.invalid'))
      or (tg_op <> 'DELETE' and (new.ver87_auth_user_id is not null or lower(new.email) like '%@ver87-admin.invalid')) then
      raise exception 'Managed system administrator record' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger ver87_guard_employee
before insert or update or delete on public.employees
for each row execute function ver87_admin.guard_employee();
commit;
