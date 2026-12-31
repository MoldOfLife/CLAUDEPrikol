import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** A tiny address bar: like a browser, it reports a change only when the hash really changes. */
function fakeWindow(hash: string) {
  const subs: (() => void)[] = [];
  const location = {
    get hash() { return hash; },
    set hash(v: string) { const next = v && !v.startsWith('#') ? `#${v}` : v; if (next !== hash) { hash = next; subs.forEach((f) => f()); } },
  };
  return { win: { location, addEventListener: (_: string, f: () => void) => { subs.push(f); } }, wipe: () => { hash = ''; } };
}
beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });

it('opens the right page for an address', async () => {
  const { pageOf } = await import('../src/page');
  expect(['', '#calc', '#list', '#mail', '#r=abc', '#other'].map(pageOf)).toEqual(['home', 'calc', 'list', 'mail', 'calc', 'home']);
});

it('goes to the menu after a share link has wiped itself from the address', async () => {
  const { win, wipe } = fakeWindow('#r=abc');
  vi.stubGlobal('window', win);
  const { go, onPage } = await import('../src/page');
  expect(onPage('calc')).toBe(true);
  wipe();
  go('home');
  expect(onPage('home')).toBe(true);
  go('list');
  expect(onPage('list')).toBe(true);
  expect(win.location.hash).toBe('#list');
});
