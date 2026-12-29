import { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { Employee } from '../types';
import { supabase } from '../../lib/supabase';
import { toast } from 'sonner';
import { ver87AdminAuth, verifyVer87Admin } from '../data/ver87AdminRegistration';

const SESSION_TIMEOUT_MS = 10 * 60 * 1000; // 10分
const ACTIVITY_THROTTLE_MS = 10 * 1000;    // イベント処理を10秒に1回に間引く

interface AuthContextType {
  currentUser: Employee | null;
  login: (email: string, password: string) => Promise<boolean>;
  loginVer87Admin: (employee: Employee, departmentId: string, password: string) => Promise<boolean>;
  logout: () => void;
  isManager: boolean;
  loading: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const STORAGE_KEY_CURRENT_USER = 'shift-management-current-user';

export function AuthProvider({ children }: { children: ReactNode }) {
  // 旧バージョンのlocalStorageキー（アンダースコア形式）を起動時に自動削除
  useEffect(() => {
    const oldKeys = Object.keys(localStorage).filter(key => key.startsWith('shift_management_'));
    oldKeys.forEach(key => localStorage.removeItem(key));
  }, []);

  const [currentUser, setCurrentUser] = useState<Employee | null>(() => {
    const stored = localStorage.getItem(STORAGE_KEY_CURRENT_USER);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (parsed.ver87GhostSession || parsed.email?.toLowerCase().endsWith('@ver87-admin.invalid')) return null;
    // localStorage内の古いデータ（snake_case）にも対応
    return {
      ...parsed,
      departmentId: parsed.departmentId ?? parsed.department_id ?? undefined,
      displayOrder: parsed.displayOrder ?? parsed.display_order ?? 0,
    };
  });
  const [loading, setLoading] = useState(false);
  const adminBusy = useRef(false);
  const adminSignOut = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (currentUser && !currentUser.ver87GhostSession) {
      const { password: _pw, ...userWithoutPassword } = currentUser;
      localStorage.setItem(STORAGE_KEY_CURRENT_USER, JSON.stringify(userWithoutPassword));
    } else {
      localStorage.removeItem(STORAGE_KEY_CURRENT_USER);
    }
  }, [currentUser]);

  useEffect(() => {
    const listener = ver87AdminAuth.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') setCurrentUser(user => user?.ver87GhostSession ? null : user);
    });
    return () => listener.data.subscription.unsubscribe();
  }, []);

  const loginVer87Admin = async (employee: Employee, departmentId: string, password: string) => {
    if (adminBusy.current) return false;
    adminBusy.current = true;
    setLoading(true);
    try {
      await adminSignOut.current;
      const verified = await verifyVer87Admin(employee, departmentId, password);
      if (!verified) return false;
      setCurrentUser(verified);
      return true;
    } catch {
      return false;
    } finally {
      adminBusy.current = false;
      setLoading(false);
    }
  };

  const login = async (email: string, password: string): Promise<boolean> => {
    if (email.toLowerCase().endsWith('@ver87-admin.invalid')) return false;
    try {
      setLoading(true);
      
      const { data, error } = await supabase
        .from('employees')
        .select('*')
        .eq('email', email)
        .eq('password', password)
        .single();
      
      if (error || !data) {
        return false;
      }
      
      // Supabaseのsnake_caseをcamelCaseに変換して保存
      setCurrentUser({
        ...data,
        departmentId: data.department_id ?? undefined,
        displayOrder: data.display_order ?? 0,
        adminType: data.admin_type === 'system_admin' ? 'system_admin' as const : undefined,
      });
      return true;
    } catch (error) {
      return false;
    } finally {
      setLoading(false);
    }
  };

  // 30分無操作でセッション自動終了
  useEffect(() => {
    if (!currentUser) return;

    let timer: ReturnType<typeof setTimeout>;
    let lastReset = 0;

    const resetTimer = () => {
      const now = Date.now();
      if (now - lastReset < ACTIVITY_THROTTLE_MS) return;
      lastReset = now;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const minutes = SESSION_TIMEOUT_MS / (60 * 1000);
        toast.warning(`${minutes}分間操作がなかったため、自動的にログアウトしました。`, { duration: 6000 });
        logout();
      }, SESSION_TIMEOUT_MS);
    };

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];
    events.forEach(e => window.addEventListener(e, resetTimer, { passive: true }));
    resetTimer(); // ログイン直後にタイマーをセット

    return () => {
      clearTimeout(timer);
      events.forEach(e => window.removeEventListener(e, resetTimer));
    };
  }, [currentUser]);

  const logout = () => {
    if (currentUser?.ver87GhostSession) {
      adminSignOut.current = ver87AdminAuth.auth.signOut({ scope: 'local' }).catch(() => undefined);
    }
    setCurrentUser(null);
  };

  const isManager = currentUser?.role === 'manager';

  return (
    <AuthContext.Provider value={{ currentUser, login, loginVer87Admin, logout, isManager, loading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    return {
      currentUser: null,
      login: async () => false,
      loginVer87Admin: async () => false,
      logout: () => {},
      isManager: false,
      loading: false,
    } as AuthContextType;
  }
  return context;
}
