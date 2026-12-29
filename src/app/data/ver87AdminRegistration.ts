import { createIsolatedClient } from '../../lib/supabase';
import type { Employee } from '../types';

export const ver87Registrar = createIsolatedClient({
  auth: { storageKey: 'ver87-registrar', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

export const ver87AdminAuth = createIsolatedClient({
  auth: { storageKey: 'ver87-admin-login', persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
});

export async function authorizeRegistration(password: string) {
  const { data, error } = await ver87Registrar.auth.signInWithPassword({
    email: 'sysadmin@shift-management.internal', password,
  });
  if (error || !data.session) return null;
  let allowed = false;
  try {
    const { data: permission, error: reason } = await ver87Registrar.rpc('ver87_can_register_admin');
    allowed = !reason && permission === true;
    return allowed ? 'registration' : 'legacy';
  } finally {
    if (!allowed) await closeRegistration();
  }
}

export async function closeRegistration() {
  await ver87Registrar.auth.signOut({ scope: 'local' }).catch(() => undefined);
}

export function isVer87GhostRecord(employee: Employee) {
  return employee.adminType === 'system_admin' && !employee.departmentId &&
    employee.email.toLowerCase().endsWith('@ver87-admin.invalid');
}

export async function verifyVer87Admin(employee: Employee, departmentId: string, password: string): Promise<Employee | null> {
  const client = ver87AdminAuth;
  if (!client || !isVer87GhostRecord(employee)) return null;
  let verified = false;
  try {
    const { data, error } = await client.auth.signInWithPassword({ email: employee.email, password });
    if (error || !data.session || data.user.id !== employee.id) return null;
    const { data: context, error: reason } = await client.rpc('ver87_my_admin_context', { p_department_id: departmentId }).maybeSingle<{
      employee_id: string; employee_name: string; department_id: string;
    }>();
    if (reason || !context || context.employee_id !== data.user.id || context.department_id !== departmentId) return null;
    verified = true;
    return {
      id: context.employee_id, name: context.employee_name, departmentId: context.department_id,
      role: 'manager', adminType: 'system_admin', ver87GhostSession: true,
      email: '', password: '', phone: '', position: 'システム管理者', color: '#4338ca',
    };
  } finally {
    if (!verified) await client.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}
