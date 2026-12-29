import assert from 'node:assert/strict';
import { test } from 'node:test';

test('Edge registration uses managed API keys and preserves caller authorization', async t => {
  const origin = 'http://127.0.0.1:54321';
  const publicKey = 'sb_publishable_fixture';
  const secretKey = 'sb_secret_fixture';
  const caller = 'Bearer fixture-user-token';
  const events = [];
  let serve;
  const env = {
    SUPABASE_URL: origin,
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publicKey }),
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: secretKey }),
  };
  globalThis.Deno = {
    env: { get: name => {
      assert.ok(Object.hasOwn(env, name), `Unexpected environment lookup: ${name}`);
      return env[name];
    } },
    serve: handler => { serve = handler; },
  };
  const fetch = globalThis.fetch;
  t.after(() => { delete globalThis.Deno; globalThis.fetch = fetch; });
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, origin);
    if (url.pathname === '/rest/v1/rpc/ver87_can_register_admin') {
      assert.equal(request.headers.get('apikey'), publicKey);
      assert.equal(request.headers.get('Authorization'), caller);
      events.push('authorize');
      return Response.json(true);
    }
    assert.equal(request.headers.get('apikey'), secretKey);
    if (url.pathname === '/auth/v1/admin/users') {
      events.push('auth');
      return Response.json({ id: 'fixture-new-admin' });
    }
    assert.equal(url.pathname, '/rest/v1/employees');
    const row = await request.json();
    assert.equal(row.ver87_auth_user_id, 'fixture-new-admin');
    events.push('employee');
    return new Response(null, { status: 201 });
  };
  await import(process.env.VER87_EDGE_TEST_BUNDLE);
  assert.ok(serve);
  const call = async body => serve(new Request(origin, {
    method: 'POST', headers: { Authorization: caller, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  assert.equal((await call({})).status, 400);
  assert.deepEqual(events, ['authorize']);
  assert.equal((await call({ name: 'Fixture manager', password: 'fixture password' })).status, 201);
  assert.deepEqual(events, ['authorize', 'authorize', 'auth', 'employee']);
});
