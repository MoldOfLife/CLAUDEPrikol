import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS module
import { MAX_PIC, MAX_PICS, MAX_TEXT, MAX_TITLE, cleanPost } from '../../../api/news.mjs';
import { ask, nowFeed, pause } from '../src/news/feed';
import { dayOf, dayText, levelOf, LIMITS, merge, picOf, POSTS, tidy, toSaved, unread } from '../src/news/posts';

const PICS = POSTS.flatMap((p) => p.pics ?? []);

const at = (f: string) => new URL(`../src/${f}`, import.meta.url), text = (f: string) => readFileSync(at(f), 'utf8');
const file = (src: string) => decodeURIComponent(src.split('/').pop()!);

/** Width and height as the picture itself says. */
function sizeOf(b: Buffer): [number, number] {
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`not a webp the test knows: ${kind}`);
}

describe('the posts', () => {
  it('stand newest first, each with a real day and a number or a time of its own', () => {
    for (const p of POSTS) {
      expect(p.id).toMatch(/^\d{4}-\d\d-\d\d\.(\d|t([01]\d|2[0-3])[0-5]\d[0-5]\d)$/); // ids are compared as text; the server knows only these two forms
      expect(new Date(`${dayOf(p)}T00:00:00Z`).toISOString().slice(0, 10)).toBe(dayOf(p));
      expect(p.title.trim() && p.text.trim()).toBeTruthy();
    }
    const ids = POSTS.map((p) => p.id);
    expect(ids).toEqual([...new Set(ids)].sort().reverse());
  });
  it('have pictures of the written size, light and described, and no file lies there unused', () => {
    for (const p of PICS) {
      const b = readFileSync(at(`news/img/${file(p.src)}`));
      expect([file(p.src), ...sizeOf(b)]).toEqual([file(p.src), p.w, p.h]);
      expect(b.length).toBeLessThan(130_000);
      expect(p.alt.length).toBeGreaterThan(10);
    }
    expect(readdirSync(at('news/img')).filter((f) => !f.startsWith('.')).sort()).toEqual(PICS.map((p) => file(p.src)).sort());
    expect(PICS.length).toBeGreaterThan(0); // the first one is on the banner
    expect(new Set(PICS.map((p) => p.id)).size).toBe(PICS.length); // the name of a picture is its address and stands in the edits
  });
  it('can all be edited on the site: the server takes every one of them as it is', () => {
    for (const p of POSTS) expect(cleanPost(toSaved(p))).toEqual(toSaved(p));
    expect([MAX_TITLE, MAX_TEXT, MAX_PICS, MAX_PIC]).toEqual([LIMITS.title, LIMITS.text, LIMITS.pics, LIMITS.bytes]);
  });
  it('hold no e-mail and no phone number', () => {
    for (const p of POSTS) expect(`${p.title} ${p.text}`).not.toMatch(/\S@\S|\d{3}\D{0,2}\d{3}\D?\d{4}/);
  });
});

describe('the feed', () => {
  it('counts the posts above the last one seen, also when that one has been deleted since', () => {
    const list = ['2026-12-30.1', '2026-12-29.2', '2026-12-29.1', '2026-12-27.1'].map((id) => ({ id, title: '', text: '' }));
    expect(['', '2026-12-27.1', '2026-12-28.1', '2026-12-29.1', '2026-12-30.1'].map((seen) => unread(seen, list))).toEqual([4, 3, 3, 2, 0]);
  });
  it('says the day as people do', () => {
    const now = new Date(2027, 0, 1, 0, 5);
    expect(['2027-01-02', '2027-01-01', '2026-12-31', '2026-12-30'].map((d) => dayText(d, now))).toEqual(['сегодня', 'сегодня', 'вчера', '30 декабря 2026 г.']);
    expect(dayText('2026-12-27', new Date(2026, 11, 29, 23, 59))).toBe('27 декабря');
    expect(dayText('2026-03-28', new Date(2026, 2, 29, 12))).toBe('вчера'); // the night the clocks change
  });
  it('knows its addresses', () => {
    expect(['', '#calc', '#newspaper', '#news', '#news/lights', '#news/nothing', '#news/'].map((h) => levelOf(h, POSTS))).toEqual([0, 0, 0, 1, 2, 1, 1]);
    expect(picOf('#news/lights', POSTS)).toBe(PICS.find((p) => p.id === 'lights'));
    expect(['', '#news', '#news/', '#news/nothing', '#news/lights/x'].map((h) => picOf(h, POSTS))).toEqual([null, null, null, null, null]);
    expect(levelOf('#news/lights', merge({ '2026-12-29.2': { t: 'a', x: '' } }))).toBe(1); // taken out of the post: only the feed
  });
  it('lays what was edited on the site over the posts of the code', () => {
    const code = [{ id: '2026-12-29.2', title: 'два', text: 'x', pics: [PICS[0]] }, { id: '2026-12-29.1', title: 'один', text: 'x' }], up = { id: 'a'.repeat(16), w: 40, h: 30 };
    const all = merge({
      '2026-12-29.1': { t: 'один!', x: 'y', p: [PICS[0].id, 'no-such-picture', up] },
      '2026-12-29.2': { t: '', x: '', gone: 1 },
      '2026-12-29.t154207abcdef': { t: 'днём', x: '' },
      '2026-12-30.t080000abcdef': { t: 'утром', x: '' },
      '2026-12-28.t235959abcdef': { t: 'вчера', x: '' },
    }, code);
    expect(all.map((p) => p.title)).toEqual(['утром', 'днём', 'один!', 'вчера']);
    expect(all[2].pics).toEqual([PICS[0], { ...up, src: `/api/news?pic=${up.id}`, alt: 'один!' }]);
    expect(merge({}, code)).toEqual(code);
    expect(toSaved(all[2])).toEqual({ t: 'один!', x: 'y', p: [PICS[0].id, up] }); // and back again, as the form needs it
  });
  it('asks often while it is read and seldom when nobody touches the page', () => {
    const min = 60_000;
    expect([[true, 0], [true, 5 * min], [true, 20 * min], [false, 0], [false, 5 * min]].map(([open, idle]) => pause(open as boolean, idle as number))).toEqual([2000, 10_000, min, 3000, 15_000]);
    expect(8 * 31 * 24 * 60 * min / pause(true, 60 * min)).toBeLessThan(400_000); // eight pages left open for a whole month
  });
  it('knows why nobody can edit: the site has no editor, or its database does not answer', async () => {
    const real = globalThis.fetch, all = { rev: 'a', posts: {} };
    const say = async (status: number, body: object) => {
      globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
      return [await ask({ a: 'feed' }).then(() => 'ok', (e) => e.code), nowFeed().edit, nowFeed().off];
    };
    try {
      expect(await say(200, { ...all, edit: false, adm: false })).toEqual(['ok', false, 'nobody']);
      expect(await say(200, { edit: false, adm: true, same: true })).toEqual(['ok', false, undefined]); // a reader is told nothing
      expect(await say(502, { error: 'store', edit: false })).toEqual(['net', false, undefined]);
      expect(await say(503, { error: 'store-off', edit: true })).toEqual(['net', false, 'store']);
      expect(await say(200, { edit: true, adm: true, same: true })).toEqual(['ok', true, undefined]);
      expect(await say(502, { error: 'store', edit: true })).toEqual(['net', true, 'store']); // the pencils stay, the text in the form too
      expect(await say(200, { ...all, edit: true, adm: true })).toEqual(['ok', true, undefined]);
    } finally { globalThis.fetch = real; }
  });
  it('keeps a number and a short word with the next one', () => {
    expect(tidy('Ждали около 6 секунд, и с водителем в 04:30')).toBe('Ждали около 6\u00a0секунд, и\u00a0с\u00a0водителем в\u00a004:30');
  });
  it('is only on the start screen and touches nothing but itself', () => {
    const files = readdirSync(at(''), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f));
    expect(files.filter((f) => /from '\.{1,2}\/(?:news\/)?News'/.test(text(f)))).toEqual(['Home.tsx']);
    const css = text('news/news.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*\}/g, '');
    const names = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@')).flatMap((s) => s.split(/,(?![^(]*\))/));
    expect(names.length).toBeGreaterThan(30);
    expect(names.filter((s) => !s.includes('.nw'))).toEqual([]);
  });
});
