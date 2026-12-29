import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createRegistrationHandler } from '../supabase/functions/ver87-admin-registration/handler.mjs';

const password = 'fixture passphrase';
const request = (bearer, body = { name: ' 架空 管理者 ', password }, origin = 'http://localhost:5173') =>
  new Request('http://localhost/registration', {
    method: 'POST',
    headers: { Origin: origin, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });

test('registration validates authorization, links the ghost employee, and compensates on failure', async () => {
  const events = [];
  let fail = false;
  const handler = createRegistrationHandler({
    authorize: async bearer => bearer === 'Bearer registrar',
    createAccount: async (email, secret) => {
      assert.equal(secret, password);
      assert.equal(email, 'generated@ver87-admin.invalid');
      events.push('create');
      return 'auth-id';
    },
    writeEmployee: async row => {
      assert.equal(row.id, 'auth-id');
      assert.equal(row.ver87_auth_user_id, 'auth-id');
      assert.equal(row.name, '架空 管理者');
      assert.equal(row.department_id, null);
      assert.equal(row.admin_type, 'system_admin');
      assert.notEqual(row.password, password);
      if (fail) throw Error('fixture failure');
      events.push('write');
    },
    removeAccount: async id => { assert.equal(id, 'auth-id'); events.push('remove'); },
    newId: () => 'generated',
    reportFailure: () => assert.fail('unexpected cleanup failure'),
  });
  assert.equal((await handler(request())).status, 401);
  assert.equal((await handler(request('staff'))).status, 403);
  assert.equal((await handler(request('registrar', undefined, 'https://example.invalid'))).status, 403);
  const productionPreflight = await handler(new Request('https://example.invalid', {
    method: 'OPTIONS', headers: { Origin: 'https://shift-management-system-nine.vercel.app' },
  }));
  assert.equal(productionPreflight.status, 204);
  assert.equal(productionPreflight.headers.get('Access-Control-Allow-Origin'), 'https://shift-management-system-nine.vercel.app');
  assert.equal((await handler(request('registrar', { name: ' ', password }))).status, 400);
  assert.equal((await handler(request('registrar', { name: '管理者', password: '短い' }))).status, 400);
  assert.deepEqual(events, []);
  const result = await handler(request('registrar'));
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), { name: '架空 管理者' });
  fail = true;
  assert.equal((await handler(request('registrar'))).status, 500);
  assert.deepEqual(events, ['create', 'write', 'create', 'remove']);
});

test('DB verifies registrar by auth ID and blocks legacy writes to managed employee records', async t => {
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const db = new PGlite();
  t.after(() => db.close());
  const registrar = '10000000-0000-4000-8000-000000000001';
  const staff = '10000000-0000-4000-8000-000000000002';
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql as
    $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
    insert into auth.users values ('${registrar}', 'sysadmin@shift-management.internal', now()),
      ('${staff}', 'fixture@ver87-admin.invalid', now());
    create table public.employees (id uuid primary key, email text not null, department_id uuid, admin_type text);
    grant select, insert, update, delete on public.employees to anon, authenticated, service_role;
  `);
  await db.exec(await readFile(new URL('../supabase-ver87-admin-registration.sql', import.meta.url), 'utf8'));
  await db.exec(`set role anon`);
  await assert.rejects(db.query('select public.ver87_can_register_admin()'), { code: '42501' });
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${staff}'`);
  assert.deepEqual((await db.query('select public.ver87_can_register_admin() as allowed')).rows, [{ allowed: false }]);
  await db.exec(`set request.jwt.claim.sub = '${registrar}'`);
  assert.deepEqual((await db.query('select public.ver87_can_register_admin() as allowed')).rows, [{ allowed: true }]);
  const insert = `insert into public.employees values ('${staff}', 'fixture@ver87-admin.invalid', null, 'system_admin', '${staff}')`;
  await assert.rejects(db.exec(insert), { code: '42501' });
  await db.exec(`set role service_role; ${insert}; set role anon;`);
  await assert.rejects(db.exec('update public.employees set admin_type = null'), { code: '42501' });
  await assert.rejects(db.exec('delete from public.employees'), { code: '42501' });
});
