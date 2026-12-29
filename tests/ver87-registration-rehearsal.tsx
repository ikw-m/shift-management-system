import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import ExcelJS from 'exceljs';

const origin = 'http://127.0.0.1:54321';
const db = process.env.PHASE3_REHEARSAL_DB;
const secret = process.env.PHASE3_LOCAL_JWT_SECRET;
assert.match(db ?? '', /^supabase_db_phase3-rehearsal-[a-f0-9]{16}$/);
assert.match(secret ?? '', /^[a-f0-9]{64}$/);
const endpoints = { auth: 'http://127.0.0.1:9999', rest: 'http://127.0.0.1:3000' };
const departments = [
  { id: '00000000-0000-4000-8000-000000000087', departmentName: '検証店舗 A', displayOrder: 1 },
  { id: '00000000-0000-4000-8000-000000000088', departmentName: '検証店舗 B', displayOrder: 2 },
];
const staffIds = ['00000000-0000-4000-8000-000000000091', '00000000-0000-4000-8000-000000000092'];
const shiftIds = ['00000000-0000-4000-8000-000000000093', '00000000-0000-4000-8000-000000000094'];
const staffNames = ['店舗Aのスタッフ', '店舗Bのスタッフ'];
assert.equal(process.env.PHASE3_AUTH_URL, endpoints.auth);
assert.equal(process.env.PHASE3_REST_URL, endpoints.rest);

const sql = (input: string) => execFileSync('docker', [
  'exec', '-i', db!, 'psql', '-U', 'postgres', '-d', 'postgres', '-XqAt', '-v', 'ON_ERROR_STOP=1',
], { input, encoding: 'utf8' }).trim();
function key(role: 'anon' | 'service_role') {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const value = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, exp: Math.floor(Date.now() / 1000) + 300 })}`;
  return `${value}.${createHmac('sha256', secret!).update(value).digest('base64url')}`;
}

async function localHttp(url: URL, service: keyof typeof endpoints, init: RequestInit) {
  const config = [
    `url = ${JSON.stringify(endpoints[service] + url.pathname.replace(/^\/(?:auth|rest)\/v1/, '') + url.search)}`,
    `request = ${JSON.stringify(init.method ?? 'GET')}`,
    ...Array.from(new Headers(init.headers), ([name, value]) => `header = ${JSON.stringify(`${name}: ${value}`)}`),
  ];
  if (init.body != null) config.push(`data-binary = ${JSON.stringify(String(init.body))}`);
  const raw = execFileSync('docker', ['exec', '-i', db!, 'curl', '-sS', '--include', '--max-time', '10', '--config', '-'],
    { input: config.join('\n') + '\n', encoding: 'utf8' });
  const boundary = raw.indexOf('\r\n\r\n');
  assert.ok(boundary >= 0);
  const [statusLine, ...fields] = raw.slice(0, boundary).split('\r\n');
  const status = Number(statusLine.split(' ')[1]);
  const headers = new Headers();
  for (const field of fields) {
    const colon = field.indexOf(':');
    if (colon > 0) headers.append(field.slice(0, colon), field.slice(colon + 1).trim());
  }
  return new Response([204, 205, 304].includes(status) ? null : raw.slice(boundary + 4), { status, headers });
}

test('administrator registration and PC/mobile sign-in against isolated Supabase', async () => {
  const dom = new JSDOM('<main id="root"></main>', { url: origin, pretendToBeVisual: true });
  const { window } = dom;
  window.HTMLElement.prototype.scrollBy ??= function () {};
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  const anon = key('anon');
  const service = key('service_role');
  const registrarPassword = randomUUID();
  const staffPassword = randomUUID();
  const newPassword = randomUUID();
  let serve: ((request: Request) => Promise<Response>) | undefined;
  const env: Record<string, string> = {
    SUPABASE_URL: origin,
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: anon }),
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: service }),
  };
  process.env.PHASE3_SCREEN_ANON_KEY = anon;
  const globals = {
    window, document: window.document, localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    BroadcastChannel: undefined,
    Deno: {
      env: { get: (name: string) => env[name] },
      serve: (handler: typeof serve) => { serve = handler; },
    },
    async fetch(input: string | URL, init: RequestInit = {}) {
      const url = new URL(input);
      assert.equal(url.origin, origin, 'Only the isolated Supabase stack may be contacted.');
      if (url.pathname.startsWith('/auth/v1/')) return localHttp(url, 'auth', init);
      if (url.pathname.startsWith('/rest/v1/')) return localHttp(url, 'rest', init);
      assert.equal(url.pathname, '/functions/v1/ver87-admin-registration');
      assert.ok(serve);
      const headers = new Headers(init.headers);
      headers.set('Origin', origin);
      return serve(new Request(url, { ...init, headers }));
    },
  };
  const previous = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.assign(globalThis, globals);
  try {
    const { createClient } = await import('@supabase/supabase-js');
    const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
    const authAdmin = createClient(origin, service, { ...options, auth: { ...options.auth, storageKey: 'fixture-admin' } });
    const registrarEmail = 'sysadmin@shift-management.internal';
    const staffEmail = 'regular-staff@example.invalid';
    for (const [email, password] of [[registrarEmail, registrarPassword], [staffEmail, staffPassword]]) {
      const { error } = await authAdmin.auth.admin.createUser({ email, password, email_confirm: true });
      assert.equal(error?.message, undefined);
    }
    sql(`
      create table public.employees (
        id uuid primary key, department_id uuid, name text not null, email text not null unique,
        position text, role text not null, admin_type text, password text not null,
        color text not null, display_order integer, holiday_management boolean
      );
      grant select, insert on public.employees to service_role;
      create table public.departments (id uuid primary key);
      insert into public.departments values ('${departments[0].id}'), ('${departments[1].id}');
      create table public.system_settings (key text primary key, value text not null);
      insert into public.system_settings values ('maintenance_mode', 'true');
      grant select on public.system_settings, public.employees to anon;
    `);
    sql(readFileSync('supabase-ver87-admin-registration.sql', 'utf8') +
      readFileSync('supabase-ver87-admin-login.sql', 'utf8') + "\nnotify pgrst, 'reload schema';");
    await import('../supabase/functions/ver87-admin-registration/index');
    const { ver87Registrar, ver87AdminAuth } = await import('../src/app/data/ver87AdminRegistration');
    assert.ok(ver87Registrar);
    assert.ok(ver87AdminAuth);
    const { Ver87AdminRegistration } = await import('../src/app/components/Ver87AdminRegistration');
    const { LoginDialog } = await import('../src/app/components/LoginDialog');
    const { MobileLogin } = await import('../src/app/components/mobile/MobileLogin');
    const { AuthProvider, useAuth } = await import('../src/app/context/AuthContext');
      const { DataProvider, useData } = await import('../src/app/context/DataContext');
      const { AppContent } = await import('../src/app/components/AppContent');
      const { supabase } = await import('../src/lib/supabase');
      // Realtime is not part of this fixture. All database requests still use real local PostgREST.
      const on = { on: () => on, subscribe: () => on };
      supabase.channel = (() => on) as unknown as typeof supabase.channel;
      supabase.removeChannel = (async () => 'ok') as typeof supabase.removeChannel;
    const { act } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(window.document.getElementById('root')!);
    try {
      const render = async () => {
        await act(async () => root.render(<Ver87AdminRegistration onClose={() => {}} />));
        assert.equal(window.document.querySelectorAll('dialog input').length, 2);
        assert.equal(window.document.querySelector('dialog select'), null);
      };
      const enter = async (selector: string, value: string) => {
        const field = window.document.querySelector<HTMLInputElement>(selector);
        assert.ok(field);
        await act(async () => {
          Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
          field.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
      };
      const submit = async (name: string) => {
        await enter('input:not([type="password"])', name);
        await enter('input[type="password"]', newPassword);
        await act(async () => {
          window.document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        });
      };
      const registerAs = async (email: string, password: string) => {
        const login = await ver87Registrar.auth.signInWithPassword({ email, password });
        assert.equal(login.error?.message, undefined);
        // The schema reload notification is asynchronous.
        for (let attempt = 0; attempt < 20; attempt++) {
          const check = await ver87Registrar.rpc('ver87_can_register_admin');
          if (check.error?.code === 'PGRST202' && attempt < 19) {
            await delay(100);
            continue;
          }
          assert.equal(check.error?.message, undefined);
          assert.equal(check.data, email === registrarEmail);
          break;
        }
      };
      await registerAs(staffEmail, staffPassword);
      await render();
      await submit('登録不可');
      assert.match(window.document.querySelector('[role="alert"]')?.textContent ?? '', /登録を確認できません/);
      assert.equal(sql('select count(*) from public.employees'), '0');
      assert.equal(sql('select count(*) from auth.users'), '2');
      await ver87Registrar.auth.signOut({ scope: 'local' });
      await registerAs(registrarEmail, registrarPassword);
      await submit('検証用 管理者');
      assert.match(window.document.querySelector('[role="status"]')?.textContent ?? '', /検証用 管理者.*登録しました/);
      assert.equal(window.document.querySelector<HTMLInputElement>('input[type="password"]')?.value, '');
      const employee = JSON.parse(sql(`
        select json_build_object('id', e.id, 'email', e.email, 'name', e.name, 'detached', e.department_id is null,
          'admin', e.admin_type = 'system_admin', 'linked', e.id = u.id and e.email = u.email,
          'legacy_has_input', e.password = '${newPassword}')
        from public.employees e join auth.users u on e.ver87_auth_user_id = u.id;
      `));
      assert.equal(employee.name, '検証用 管理者');
      for (const check of ['detached', 'admin', 'linked']) assert.equal(employee[check], true);
      assert.equal(employee.legacy_has_input, false);
      assert.equal(sql('select count(*) from public.employees'), '1');
      await ver87Registrar.auth.signOut({ scope: 'local' });
      const today = new Date();
      const shiftDate = new Date(today.getFullYear(), today.getMonth(), 15).toISOString();
      sql(`
        alter table public.departments add column department_name text, add column display_order integer;
        update public.departments set department_name = '検証店舗 A', display_order = 1 where id = '${departments[0].id}';
        update public.departments set department_name = '検証店舗 B', display_order = 2 where id = '${departments[1].id}';
        alter table public.employees add column hire_date date;
        insert into public.employees(id, department_id, name, email, role, password, color, hire_date, display_order)
        values ('${staffIds[0]}', '${departments[0].id}', '${staffNames[0]}', 'store-a@example.invalid', 'staff', 'fixture', '#4338ca', '2000-01-01', 1),
          ('${staffIds[1]}', '${departments[1].id}', '${staffNames[1]}', 'store-b@example.invalid', 'staff', 'fixture', '#4338ca', '2000-01-01', 1);
        update public.employees set hire_date = '2000-01-01' where id = '${employee.id}';
        create table public.availabilities (
          id uuid primary key default gen_random_uuid(), employee_id uuid not null references public.employees(id),
          date text not null, start_time text not null, end_time text not null, status text not null,
          shift_type text default 'karintou', wish_level integer default 2, is_paid_leave boolean default false,
          submitted_at timestamptz default now(), reviewed_at timestamptz, reviewed_by text
        );
        insert into public.availabilities (id, employee_id, date, start_time, end_time, status)
        values ('${shiftIds[0]}', '${staffIds[0]}', '${shiftDate}', '09:00', '17:00', 'pending'),
          ('${shiftIds[1]}', '${staffIds[1]}', '${shiftDate}', '09:00', '17:00', 'pending'),
          (gen_random_uuid(), '${employee.id}', '${shiftDate}', '09:00', '17:00', 'approved');
        create table public.holiday_carryover (
          employee_id uuid, year integer, month integer, carryover_days integer, is_manual boolean, updated_at timestamptz,
          primary key (employee_id, year, month)
        );
        grant select on public.departments to anon;
        grant select, insert, update on public.availabilities, public.holiday_carryover to anon;
        notify pgrst, 'reload schema';
      `);
      assert.equal((await ver87Registrar.auth.signInWithPassword({ email: employee.email, password: newPassword })).error?.message, undefined);
      await ver87Registrar.auth.signOut({ scope: 'local' });
      const ghost = {
        id: employee.id, name: employee.name, email: employee.email, phone: '', position: 'システム管理者',
        role: 'staff' as const, adminType: 'system_admin' as const, color: '#4338ca', password: '',
      };
      const denied = await ver87Registrar.auth.signInWithPassword({ email: staffEmail, password: staffPassword });
      assert.equal(denied.error, null);
      assert.deepEqual((await ver87Registrar.rpc('ver87_my_admin_context', { p_department_id: departments[0].id })).data, []);
      await ver87Registrar.auth.signOut({ scope: 'local' });

      function LoginFixture({ mobile }: { mobile: boolean }) {
        const { currentUser, login, logout } = useAuth();
        const Screen = mobile ? MobileLogin : LoginDialog;
        if (!currentUser) return <Screen employees={[ghost]} departments={departments} onLogin={login} />;
        return <><output>{currentUser.name}|{currentUser.departmentId}|{currentUser.role}|{currentUser.adminType}</output>
          <button onClick={logout}>検証ログアウト</button></>;
      }
      const click = async (label: string) => {
        const button = [...window.document.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
        assert.ok(button, `Expected button: ${label}`);
        await act(async () => button.click());
      };
      for (const [i, department] of departments.entries()) {
        await act(async () => root.render(<AuthProvider key={department.id}><LoginFixture mobile={i === 1} /></AuthProvider>));
        assert.match(window.document.body.textContent ?? '', /メンテナンス中のためログインできません/);
        await click('システム管理者としてログイン');
        const select = window.document.querySelector<HTMLSelectElement>('dialog select');
        assert.ok(select);
        await act(async () => {
          select.value = department.id;
          select.dispatchEvent(new window.Event('change', { bubbles: true }));
        });
        await enter('dialog input[type="text"]', employee.name);
        const submitLogin = async (value: string) => {
          await enter('dialog input[type="password"]', value);
          await act(async () => window.document.querySelector('dialog form')!.dispatchEvent(
            new window.Event('submit', { bubbles: true, cancelable: true }),
          ));
        };
        await submitLogin('wrong password');
        assert.match(window.document.querySelector('dialog [role="alert"]')?.textContent ?? '', /ログインできません/);
        assert.equal((await ver87AdminAuth.auth.getSession()).data.session, null);
        await submitLogin(newPassword);
        assert.equal(window.document.querySelector('output')?.textContent, `${employee.name}|${department.id}|manager|system_admin`);
        assert.equal(window.localStorage.getItem('shift-management-current-user'), null);
        assert.deepEqual((await ver87AdminAuth.rpc('ver87_my_admin_context', {
          p_department_id: '00000000-0000-4000-8000-000000000089',
        })).data, []);
        await click('検証ログアウト');
        // Wait for the SDK logout (the DOM changes immediately).
        for (let attempt = 0; attempt < 20; attempt++) {
          if (!(await ver87AdminAuth.auth.getSession()).data.session) break;
          await delay(25);
        }
        assert.equal((await ver87AdminAuth.auth.getSession()).data.session, null);
      }
      let dataApi: ReturnType<typeof useData>;
      function DataProbe() {
        dataApi = useData();
        return null;
      }
      const clickTitle = async (title: string) => {
        const button = window.document.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
        assert.ok(button, `Expected button: ${title}`);
        await act(async () => button.click());
      };
      const assertHeader = (store: string) => {
        const header = window.document.querySelector('header');
        assert.ok(header?.textContent?.includes(store));
        assert.ok(header?.textContent?.includes(employee.name));
        assert.equal(window.document.body.textContent?.split(employee.name).length, 2, 'Manager name must appear only once');
      };
      for (const [i, department] of departments.entries()) {
        window.innerWidth = i === 0 ? 1280 : 390;
        await act(async () => root.render(<AuthProvider key={`app-${i}`}><DataProvider>
          <DataProbe /><AppContent />
        </DataProvider></AuthProvider>));
        await click('システム管理者としてログイン');
        const select = window.document.querySelector<HTMLSelectElement>('dialog select')!;
        await act(async () => {
          select.value = department.id;
          select.dispatchEvent(new window.Event('change', { bubbles: true }));
        });
        await enter('dialog input[type="text"]', employee.name);
        await enter('dialog input[type="password"]', newPassword);
        await act(async () => window.document.querySelector('dialog form')!.dispatchEvent(
          new window.Event('submit', { bubbles: true, cancelable: true }),
        ));
        if (i === 1) await click('シフト入力勤務希望の入力・確認・一括入力');
        assertHeader(department.departmentName);
        await assert.rejects(dataApi!.approveAvailability(shiftIds[1 - i], employee.name), /操作対象/);
        await assert.rejects(dataApi!.addAvailability({
          employeeId: employee.id, date: new Date(shiftDate), startTime: '09:00', endTime: '17:00',
          shiftType: 'karintou',
        }), /操作対象/);
        if (i === 0) {
          assert.ok(window.document.body.textContent?.includes(staffNames[0]));
          assert.ok(!window.document.body.textContent?.includes(staffNames[1]));
          await clickTitle('承認');
          assert.equal(sql(`select status from public.availabilities where id = '${shiftIds[0]}'`), 'approved');
          assert.equal(sql(`select status from public.availabilities where id = '${shiftIds[1]}'`), 'pending');
          await click('シフト確認表');
          assertHeader(department.departmentName);
          assert.ok(window.document.body.textContent?.includes(staffNames[0]));
          await click('従業員リスト');
          assertHeader(department.departmentName);
          assert.ok(window.document.body.textContent?.includes(staffNames[0]));
          assert.ok(!window.document.body.textContent?.includes(staffNames[1]));
          await click('ログアウト');
        } else {
          const option = window.document.querySelector<HTMLSelectElement>('select[aria-label="対象スタッフ"]');
          assert.deepEqual(Array.from(option?.options ?? [], entry => entry.value), [staffIds[1]]);
          const day = [...window.document.querySelectorAll('button')].find(item => item.textContent?.trim().startsWith('15日'));
          assert.ok(day);
          assert.match(day.textContent ?? '', /0\/\d+人/);
          await act(async () => day.click());
          await click('シフトを追加');
          const targets = window.document.querySelector<HTMLSelectElement>('select[aria-label="追加するシフトの対象スタッフ"]');
          assert.deepEqual(Array.from(targets?.options ?? [], entry => entry.value), [staffIds[1]]);
          await click('追加する');
          assert.equal(sql(`select count(*) from public.availabilities where employee_id = '${staffIds[1]}'`), '2');
          assert.equal(sql(`select count(*) from public.availabilities where employee_id = '${employee.id}'`), '1');
          await act(async () => root.render(null));
          await ver87AdminAuth.auth.signOut({ scope: 'local' });
        }
      }
      assert.equal(sql('select count(*) from public.employees where department_id is null'), '1');

      // Use two distinct store/month selections while maintenance mode is still active.
      const reportYear = today.getFullYear() + 1;
      sql(`
        alter table public.employees add column retirement_date date;
        update public.employees set retirement_date = '${reportYear}-01-01' where id = '${staffIds[0]}';
        update public.employees set hire_date = '${reportYear}-02-28' where id = '${staffIds[1]}';
        insert into public.employees (id, department_id, name, email, role, password, color, hire_date, retirement_date, display_order)
        select gen_random_uuid(), '${departments[0].id}', '対象外の退職者' || n, 'former-' || n || '@example.invalid',
          'staff', 'fixture', '#4338ca', '2000-01-01', '${reportYear - 1}-12-31', 0
        from generate_series(1, 15) n;
        insert into public.employees (id, department_id, name, email, role, password, color, hire_date, display_order)
        values (gen_random_uuid(), '${departments[0].id}', '入社前のスタッフ', 'future@example.invalid', 'staff', 'fixture', '#4338ca', '${reportYear}-03-01', 0),
          (gen_random_uuid(), '${departments[0].id}', '入社日未設定のスタッフ', 'undated@example.invalid', 'staff', 'fixture', '#4338ca', null, 0);
        create table public.shift_conditions (department_id uuid, year integer, annual_holiday_days integer, data jsonb);
        create table public.daily_notes (department_id uuid, date date, note text);
        create table public.monthly_procedures (department_id uuid, year integer, month integer, procedure1 text, procedure2 text, procedure3 text);
        grant select on public.shift_conditions, public.daily_notes, public.monthly_procedures to anon;
        insert into public.shift_conditions values
          ('${departments[0].id}', ${reportYear}, 108, jsonb_build_object('year', ${reportYear},
            'rows', '[{"type":"holiday","dates":["1/1"],"requiredStaff":3}]'::jsonb));
        insert into public.daily_notes values
          ('${departments[0].id}', '${reportYear}-01-01', '店舗Aの備考'), ('${departments[1].id}', '${reportYear}-02-01', '店舗Bの備考');
        insert into public.monthly_procedures values
          ('${departments[0].id}', ${reportYear}, 1, '店舗Aの業務手順', '', ''),
          ('${departments[1].id}', ${reportYear}, 2, '店舗Bの業務手順', '', '');
        insert into public.availabilities (employee_id, date, start_time, end_time, status, is_paid_leave) values
          ('${staffIds[0]}', '${reportYear - 1}-12-31T15:00:00.000Z', '09:00', '17:00', 'approved', false),
          ('${staffIds[0]}', '${reportYear}-01-01T15:00:00.000Z', '09:00', '17:00', 'approved', true),
          ('${staffIds[0]}', '${reportYear}-01-02T15:00:00.000Z', '09:00', '17:00', 'pending', false),
          ('${staffIds[0]}', '${reportYear}-01-31T15:00:00.000Z', '10:00', '18:00', 'approved', false),
          ('${staffIds[1]}', '${reportYear}-01-31T15:00:00.000Z', '09:00', '17:00', 'approved', false),
          ('${employee.id}', '${reportYear - 1}-12-31T15:00:00.000Z', '09:00', '17:00', 'approved', false);
        notify pgrst, 'reload schema';
      `);
      const changeSelect = async (selector: string, value: string) => {
        const field = window.document.querySelector<HTMLSelectElement>(selector);
        assert.ok(field?.querySelector(`option[value="${value}"]`), `${selector}: ${value}`);
        await act(async () => {
          field.value = value;
          field.dispatchEvent(new window.Event('change', { bubbles: true }));
        });
      };
      const originalObjectURL = URL.createObjectURL;
      const originalRevokeURL = URL.revokeObjectURL;
      window.HTMLAnchorElement.prototype.click = () => {};
      try {
        await act(async () => root.render(<AuthProvider><DataProvider><LoginDialog employees={[ghost]} departments={departments} onLogin={async () => {
          assert.fail('Export must not trigger application login');
        }} /></DataProvider></AuthProvider>));
        for (const [index, month] of [[0, 1], [1, 2], [0, 2]]) {
          const department = departments[index];
          const afterRetirement = index === 0 && month === 2;
          await changeSelect('select', department.id);
          const loginIcon = window.document.querySelector<HTMLButtonElement>('button[aria-label="ログインアイコン"]');
          assert.ok(loginIcon);
          await act(async () => loginIcon.click());
          await changeSelect('select[aria-label="対象年"]', String(reportYear));
          await changeSelect('select[aria-label="対象月"]', String(month));
          let captured: Blob | undefined;
          URL.createObjectURL = blob => { captured = blob; return 'blob:isolated-rehearsal'; };
          URL.revokeObjectURL = () => {};
          await act(async () => {
            await click('Excelダウンロード');
            for (let attempts = 0; !captured && attempts < 200; attempts++) await delay(25);
          });
          assert.ok(captured, 'Expected a login-free XLSX download');
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.load(await captured.arrayBuffer());
          assert.equal(workbook.worksheets.length, 4);
          const values: string[] = [];
          workbook.eachSheet(sheet => sheet.eachRow(row => row.eachCell(cell => {
            values.push(cell.text);
          })));
          const label = index === 0 ? '店舗A' : '店舗B';
          if (!afterRetirement) {
            for (const expected of [staffNames[index], `${label}の備考`, `${label}の業務手順`]) {
              assert.ok(values.some(value => value.includes(expected)), expected);
            }
          }
          for (const unexpected of [
            staffNames[1 - index], ghost.name, index === 0 ? '店舗Bの備考' : '店舗Aの備考',
            '対象外の退職者', '入社前のスタッフ', '入社日未設定のスタッフ',
            ...(afterRetirement ? [staffNames[0], '10:00-18:00'] : []),
          ]) {
            assert.ok(!values.some(value => value.includes(unexpected)), unexpected);
          }
          if (afterRetirement) {
            assert.ok(values.some(value => /^1日\(.+?\)\s*【0\/0人】/.test(value)), 'An approved shift after the retirement month does not count');
          } else if (index === 0) {
            assert.ok(values.some(value => /^1日\(.+?\)\s*【1\/3人】/.test(value)), 'Month boundary: one employee, three required');
            assert.ok(values.some(value => /^2日\(.+?\)\s*【0\/0人】/.test(value)), 'Paid leave does not count as staffing');
            assert.ok(values.some(value => /^3日\(.+?\)\s*【0\/0人】/.test(value)), 'Pending shift does not count as staffing');
            assert.ok(values.some(value => value.includes('09:00-17:00') && value.includes('有　休')));
          } else {
            assert.ok(values.some(value => /^1日\(.+?\)\s*【1\/0人】/.test(value)), 'Second store/month has its own confirmed shift');
          }
          const close = window.document.querySelector<HTMLButtonElement>('button[title="閉じる"]');
          assert.ok(close);
          await act(async () => close.click());
        }
      } finally {
        URL.createObjectURL = originalObjectURL;
        URL.revokeObjectURL = originalRevokeURL;
      }
    } finally {
      await act(async () => root.unmount());
    }
  } finally {
    delete process.env.PHASE3_SCREEN_ANON_KEY;
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    window.close();
  }
});
