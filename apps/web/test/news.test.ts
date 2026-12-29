import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dayOf, dayText, levelOf, picOf, PICS, POSTS, tidy, unread } from '../src/news/posts';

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
  it('stand newest first, each with a real day and a number of its own', () => {
    for (const p of POSTS) {
      expect(p.id).toMatch(/^\d{4}-\d\d-\d\d\.\d$/); // one digit: ids are compared as text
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
    expect(POSTS.every((p) => !p.pics || (p.pics.length > 0 && p.pics.length < 3))).toBe(true);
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
    expect(['', '#calc', '#newspaper', '#news', '#news/0', '#news/99', '#news/x', '#news/'].map(levelOf)).toEqual([0, 0, 0, 1, 2, 1, 1, 1]);
    expect(picOf('#news/0')).toBe(PICS[0]);
    expect(['', '#news', '#news/', '#news/99', '#news/x'].map(picOf)).toEqual([null, null, null, null, null]);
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
