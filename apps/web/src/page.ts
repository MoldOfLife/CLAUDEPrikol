import { useSyncExternalStore } from 'react';

/** The pages of the site, by the address: the menu, #calc, #list and #mail. A shared route link (#r=…) is the calculator. */
export type Page = 'home' | 'calc' | 'list' | 'mail';
export const pageOf = (hash: string): Page => (hash.startsWith('#list') ? 'list' : hash.startsWith('#mail') ? 'mail' : hash === '#calc' || hash.startsWith('#r=') ? 'calc' : 'home');

let page: Page = typeof window === 'undefined' ? 'calc' : pageOf(window.location.hash);
const subs = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => { page = pageOf(window.location.hash); subs.forEach((f) => f()); });
}
/** The calculator stays open behind the other pages, so its shortcuts and paste must ask this first. */
export const onPage = (p: Page) => page === p;
export const usePage = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => page);
export const go = (p: Page) => {
  const hash = p === 'home' ? '' : `#${p}`;
  if (window.location.hash !== hash) { window.location.hash = hash; return; }
  // A share link wipes itself from the address, so the address may already be right while the page is not.
  if (page !== p) { page = p; subs.forEach((f) => f()); }
};
