import { createClient } from 'npm:@supabase/supabase-js@2.89.0';
import { createRegistrationHandler } from './handler.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, options);

Deno.serve(createRegistrationHandler({
  async authorize(bearer: string) {
    const caller = createClient(url, anon, { ...options, global: { headers: { Authorization: bearer } } });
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
