import { useSyncExternalStore } from 'react';

/** The three pages of the site, by the address: the menu, #calc and #list. A shared route link (#r=…) is the calculator. */
export type Page = 'home' | 'calc' | 'list';
export const pageOf = (hash: string): Page => (hash.startsWith('#list') ? 'list' : hash === '#calc' || hash.startsWith('#r=') ? 'calc' : 'home');

let page: Page = typeof window === 'undefined' ? 'calc' : pageOf(window.location.hash);
const subs = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => { page = pageOf(window.location.hash); subs.forEach((f) => f()); });
}
/** The calculator stays open behind the other pages, so its shortcuts and paste must ask this first. */
export const onPage = (p: Page) => page === p;
export const usePage = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => page);
export const go = (p: Page) => { window.location.hash = p === 'home' ? '' : p; };
