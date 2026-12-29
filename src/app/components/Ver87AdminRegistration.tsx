import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { ver87Registrar } from '../data/ver87AdminRegistration';

export function Ver87AdminRegistration({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const title = useId();
  const hint = useId();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [registered, setRegistered] = useState('');

  useEffect(() => { dialog.current?.showModal(); }, []);
  const close = () => {
    if (busy.current) return;
    dialog.current?.close();
    onClose();
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ver87Registrar || busy.current) return;
    if (!name.trim() || password.length < 12 || new TextEncoder().encode(password).length > 72) {
      setError('氏名と、12文字以上・72バイト以下のパスワードを入力してください。');
      return;
    }
    busy.current = true;
    setSaving(true);
    setError('');
    setRegistered('');
    try {
      const { data: { session } } = await ver87Registrar.auth.getSession();
      if (!session) {
        setError('管理者認証が必要です。画面を閉じて再度開いてください。');
        return;
      }
      const { data, error: failure } = await ver87Registrar.functions.invoke('ver87-admin-registration', {
        headers: { Authorization: `Bearer ${session.access_token}` },
        body: { name: name.trim(), password },
      });
      if (failure || typeof data?.name !== 'string') {
        setError('登録を確認できませんでした。管理者認証と登録状況を確認してください。');
        return;
      }
      setRegistered(data.name);
      setName('');
      setPassword('');
    } catch {
      setError('登録を確認できませんでした。接続と登録状況を確認してください。');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const field = 'min-h-11 w-full rounded-lg border border-indigo-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-indigo-700';
  return <dialog ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}
    className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-black/50">
    <h2 id={title} className="flex items-center gap-2 text-lg font-bold">
      <ShieldCheck className="size-5 text-indigo-700" aria-hidden="true" />システム管理者従業員
    </h2>
    <p className="mt-2 text-sm text-slate-700">店舗に所属しない管理者を登録します。</p>
    <form onSubmit={submit} className="mt-5 space-y-4">
      <fieldset disabled={saving} className="space-y-4">
        <label className="block space-y-1 text-sm font-medium">氏名
          <input autoFocus className={field} autoComplete="off" required maxLength={80} value={name} onChange={e => setName(e.target.value)} />
        </label>
        <label className="block space-y-1 text-sm font-medium">本人用パスワード
          <input className={field} type="password" autoComplete="new-password" aria-describedby={hint} required minLength={12} maxLength={72}
            value={password} onChange={e => setPassword(e.target.value)} />
        </label>
        <p id={hint} className="text-sm text-slate-700">12文字以上、72バイト以下。Excel出力には使いません。</p>
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      {registered && <p role="status" className="text-sm text-emerald-800">「{registered}」を登録しました。</p>}
      <div className="flex justify-end gap-2">
        <button type="button" disabled={saving} onClick={close} className="min-h-11 rounded-lg bg-slate-100 px-4 text-sm focus-visible:outline-2 focus-visible:outline-indigo-700">閉じる</button>
        <button type="submit" disabled={saving} className="min-h-11 rounded-lg bg-indigo-700 px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-indigo-900 disabled:bg-slate-600">{saving ? '登録中…' : '登録'}</button>
      </div>
    </form>
  </dialog>;
}
