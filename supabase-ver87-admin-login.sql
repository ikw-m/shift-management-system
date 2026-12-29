-- Ver.8.7: after release approval, apply after ver87-admin-registration.
begin;

-- The sign-in form uses the registered name rather than the internal email.
create unique index ver87_admin_unique_login_name
  on public.employees (name) where ver87_auth_user_id is not null;

create function public.ver87_my_admin_context(p_department_id uuid)
returns table (employee_id uuid, employee_name text, department_id uuid)
language sql stable security definer set search_path = ''
as $$
  select emp.id, emp.name, dept.id
  from public.employees emp
  join public.departments dept on dept.id = p_department_id
  where emp.ver87_auth_user_id = auth.uid()
    and emp.id = emp.ver87_auth_user_id
    and emp.department_id is null
    and emp.admin_type = 'system_admin'
    and auth.jwt() -> 'app_metadata' -> 'ver87_ghost_admin' = 'true'::jsonb;
$$;
revoke all on function public.ver87_my_admin_context(uuid) from public, anon, authenticated;
grant execute on function public.ver87_my_admin_context(uuid) to authenticated;
commit;
