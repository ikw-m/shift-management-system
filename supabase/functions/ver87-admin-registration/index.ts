import { createClient } from 'npm:@supabase/supabase-js@2.89.0';
import { createRegistrationHandler } from './handler.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
function defaultKey(name: 'SUPABASE_PUBLISHABLE_KEYS' | 'SUPABASE_SECRET_KEYS'): string {
  const raw = Deno.env.get(name);
  const key = raw ? JSON.parse(raw)?.default : undefined;
  if (typeof key !== 'string' || !key) throw new Error(`Missing default key in ${name}`);
  return key;
}
const publishable = defaultKey('SUPABASE_PUBLISHABLE_KEYS');
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(url, defaultKey('SUPABASE_SECRET_KEYS'), options);

Deno.serve(createRegistrationHandler({
  async authorize(bearer: string) {
    const caller = createClient(url, publishable, { ...options, global: { headers: { Authorization: bearer } } });
    const { data, error } = await caller.rpc('ver87_can_register_admin');
    return !error && data === true;
  },
  async createAccount(email: string, password: string) {
    const { data, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true, app_metadata: { ver87_ghost_admin: true },
    });
    if (error || !data.user) throw new Error('account_create_failed');
    return data.user.id;
  },
  async writeEmployee(row: Record<string, unknown>) {
    const { error } = await admin.from('employees').insert(row);
    if (error) throw new Error('employee_insert_failed');
  },
  async removeAccount(id: string) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw new Error('account_cleanup_failed');
  },
  newId: () => crypto.randomUUID(),
  reportFailure: (event: string, account: string) => console.error(event, account),
}));
