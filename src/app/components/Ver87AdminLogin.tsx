import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { isVer87GhostRecord, ver87AdminAuth } from '../data/ver87AdminRegistration';
import type { Department, Employee } from '../types';

export function Ver87AdminLogin({ departments, employees }: { departments: Department[]; employees: Employee[] }) {
  const { loginVer87Admin } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const title = useId();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);

  const close = () => {
    if (busy.current) return;
    dialog.current?.close();
    setOpen(false);
    setPassword('');
    setError(false);
    launcher.current?.focus();
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const matching = employees.filter(employee => isVer87GhostRecord(employee) && employee.name === name.trim());
    if (matching.length !== 1 || !departments.some(department => department.id === selection)) {
      setPassword('');
      setError(true);
      return;
    }
    busy.current = true;
    setWaiting(true);
    setError(false);
    let accepted = false;
    try {
      accepted = await loginVer87Admin(matching[0], selection, password);
    } finally {
      busy.current = false;
      setWaiting(false);
      if (accepted) close();
      else {
        setPassword('');
        setError(true);
      }
    }
  }

  if (!ver87AdminAuth) return null;
  const field = 'mt-1 min-h-11 w-full rounded-lg border border-indigo-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-indigo-700';
  return <>
    <button ref={launcher} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
      className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-indigo-300 bg-white px-4 text-sm font-semibold text-indigo-800 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-700">
      <ShieldCheck className="size-4" aria-hidden="true" />システム管理者としてログイン
    </button>
    {open && <dialog ref={dialog} aria-labelledby={title} onCancel={event => { event.preventDefault(); close(); }}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-black/50">
      <h2 id={title} className="text-lg font-bold">システム管理者ログイン</h2>
      <p className="mt-2 text-sm text-slate-700">操作する店舗を選び、登録した氏名と本人用パスワードを入力してください。</p>
      <form onSubmit={submit} className="mt-4 space-y-4">
        <fieldset disabled={waiting} className="space-y-3">
          <label className="block text-sm font-medium">操作対象の店舗
            <select autoFocus required value={selection} className={field} onChange={event => { setSelection(event.target.value); setError(false); }}>
              <option value="">店舗を選択してください</option>
              {[...departments].sort((a, b) => a.displayOrder - b.displayOrder).map(dept => <option key={dept.id} value={dept.id}>{dept.departmentName}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium">氏名
            <input type="text" required maxLength={80} autoComplete="username" value={name} className={field}
              onChange={event => { setName(event.target.value); setError(false); }} />
          </label>
          <label className="block text-sm font-medium">本人用パスワード
            <input type="password" required maxLength={72} autoComplete="current-password" value={password} className={field}
              onChange={event => { setPassword(event.target.value); setError(false); }} />
          </label>
        </fieldset>
        {error && <p role="alert" className="text-sm text-rose-800">ログインできません。店舗・氏名・パスワードを確認してください。</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={waiting} onClick={close} className="min-h-11 rounded-lg bg-slate-100 px-4 text-sm focus-visible:outline-2 focus-visible:outline-indigo-700">キャンセル</button>
          <button type="submit" disabled={waiting} className="min-h-11 rounded-lg bg-indigo-700 px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-indigo-900 disabled:bg-slate-600">{waiting ? 'ログイン中…' : 'ログイン'}</button>
        </div>
      </form>
    </dialog>}
  </>;
}
