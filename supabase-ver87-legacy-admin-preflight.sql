-- Ver.8.7: read-only inventory. No credentials, IDs or record contents are returned.
-- Do not use the report as authorization to delete records.
with legacy_departments as (
  select id from public.departments where department_name = 'システム管理'
), legacy_employees as (
  select e.id, e.email
  from public.employees e join legacy_departments d on e.department_id = d.id
  where e.name = 'Administrator'
), matched as (
  select (select count(*) from legacy_departments) = 1
     and (select count(*) from legacy_employees) = 1 as unique_pair
), target_department as (
  select id from legacy_departments where (select unique_pair from matched)
), target_employee as (
  select id, email from legacy_employees where (select unique_pair from matched)
)
select
  (select count(*) from legacy_departments) as legacy_stores,
  (select count(*) from legacy_employees) as legacy_employees,
  (select unique_pair from matched) as unique_pair,
  case when unique_pair then jsonb_build_object(
    'other_employees_in_store', (
      select count(*) from public.employees e
      where e.department_id in (select id from target_department)
        and e.id not in (select id from target_employee)
    ),
    'availabilities', (select count(*) from public.availabilities where employee_id in (select id from target_employee)),
    'holiday_carryover', (select count(*) from public.holiday_carryover where employee_id in (select id from target_employee)),
    'daily_notes', (select count(*) from public.daily_notes where department_id in (select id from target_department)),
    'monthly_procedures', (select count(*) from public.monthly_procedures where department_id in (select id from target_department)),
    'procedure_templates', (select count(*) from public.procedure_templates where department_id in (select id from target_department)),
    'shift_conditions', (select count(*) from public.shift_conditions where department_id in (select id::text from target_department)),
    'matching_auth_email', (
      select count(*) from auth.users u
      where exists (select 1 from target_employee e where lower(e.email) = lower(u.email))
    ),
    'reviewer_name_mentions', (select count(*) from public.availabilities where reviewed_by = 'Administrator')
  ) end as related_counts,
  (
    select coalesce(jsonb_agg(jsonb_build_object(
      'table', ns.nspname || '.' || child.relname,
      'constraint', fk.conname,
      'definition', pg_catalog.pg_get_constraintdef(fk.oid)
    ) order by ns.nspname, child.relname, fk.conname), '[]'::jsonb)
    from pg_catalog.pg_constraint fk
    join pg_catalog.pg_class child on child.oid = fk.conrelid
    join pg_catalog.pg_namespace ns on ns.oid = child.relnamespace
    where fk.contype = 'f' and fk.confrelid in ('public.departments'::regclass, 'public.employees'::regclass)
  ) as direct_foreign_keys
from matched;
