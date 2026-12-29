export function createRegistrationHandler({ authorize, createAccount, writeEmployee, removeAccount, newId, reportFailure }) {
  return async request => {
    const origin = request.headers.get('Origin');
    if (origin && origin !== 'https://shift-management-system-nine.vercel.app' &&
        !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]+)?$/.test(origin)) {
      return new Response(null, { status: 403 });
    }
    const headers = {
      'Access-Control-Allow-Origin': origin ?? 'http://localhost',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const respond = (status, data) => Response.json(data, { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return respond(405, { error: 'method_not_allowed' });
    const bearer = request.headers.get('Authorization');
    if (!bearer?.startsWith('Bearer ')) return respond(401, { error: 'authentication_required' });
    let account;
    try {
      if (!await authorize(bearer)) return respond(403, { error: 'not_allowed' });
      const input = await request.json().catch(() => null);
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      const password = input?.password;
      if (!name || name.length > 80 || typeof password !== 'string' ||
          password.length < 12 || new TextEncoder().encode(password).length > 72) {
        return respond(400, { error: 'invalid_input' });
      }
      const email = `${newId()}@ver87-admin.invalid`;
      account = await createAccount(email, password);
      await writeEmployee({
        id: account, ver87_auth_user_id: account, email, name, department_id: null, position: 'システム管理者',
        role: 'staff', admin_type: 'system_admin', password: newId(), color: '#4338ca',
        display_order: 0, holiday_management: false,
      });
      return respond(201, { name });
    } catch {
      if (account) {
        try { await removeAccount(account); }
        catch { reportFailure('ver87_registration_cleanup_failed', account); }
      }
      return respond(500, { error: 'registration_failed' });
    }
  };
}
