import { diffOps, newId, textOf, type Block, type Run } from '../lists/core';
import { call } from '../lists/sync';

const MINE_MS = 16 * 3_600_000;
const low = (s: string) => s.toLowerCase();

/**
 * A letter as a task in the list of this shift: its subject (marked, so that a click copies it) and a few words why.
 * The list of this shift is the newest one I started for everybody in the last hours; without one a new list begins.
 */
export async function addToList(subject: string, note: string, now = Date.now()): Promise<'done' | 'has'> {
  const a = await call({ a: 'index' });
  const l = a.lists?.filter((x) => x.by === a.me && !x.w.length && now - x.at < MINE_MS).sort((x, y) => y.at - x.at)[0];
  const list = l && (await call({ a: 'get', id: l.id })).list;
  if (list?.blocks.some((b) => low(textOf(b.r)).includes(low(subject)))) return 'has';
  const by = a.me, r: Run[] = [{ s: subject, f: 'm', by }, ...(note ? [{ s: ` — ${note}`, f: 'n', by }] : [])];
  const old = list?.blocks ?? [], end = old.reduce((n, b, i) => (textOf(b.r).trim() ? i + 1 : n), 0);
  const next: Block[] = [...old.slice(0, end), { id: newId(), t: 'ck', r, at: now }, ...old.slice(end)];
  await call({ a: 'save', id: list?.id ?? newId(), fresh: !list, ops: diffOps(old, next) });
  return 'done';
}
