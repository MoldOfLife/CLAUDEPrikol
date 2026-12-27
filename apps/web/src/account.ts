/** Who is signed in (server cookie, HttpOnly: the page never sees the session itself). */
import { useEffect, useState } from 'react';

export type Account = { configured: boolean; email: string | null };

export async function loadAccount(signal?: AbortSignal): Promise<Account> {
  try {
    const r = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store', signal });
    if (!r.ok) return { configured: false, email: null };
    const j = await r.json();
    const email = typeof j?.email === 'string' && j.email.length <= 254 ? j.email : null;
    return { configured: j?.configured === true, email };
  } catch {
    return { configured: false, email: null };
  }
}

export async function signOut(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
}

export function useAccount(): [Account | null, () => void] {
  const [acc, setAcc] = useState<Account | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    void loadAccount(c.signal).then((a) => { if (!c.signal.aborted) setAcc(a); });
    return () => c.abort();
  }, [n]);
  return [acc, () => setN((x) => x + 1)];
}

/** "?auth=ok|denied|error|off" left by the sign-in redirect: read once, then removed from the address bar. */
export function takeAuthResult(): 'ok' | 'denied' | 'error' | null {
  const u = new URL(window.location.href);
  const v = u.searchParams.get('auth');
  if (!v) return null;
  u.searchParams.delete('auth');
  window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  return v === 'ok' || v === 'denied' || v === 'error' ? v : null;
}
