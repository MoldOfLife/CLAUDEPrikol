import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mercatorCum } from '../src/geo';
import { opensNext } from '../src/RoutePanel';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

describe('motion', () => {
  it('every animation used in the styles is defined', () => {
    const defined = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
    const used = new Set([...css.matchAll(/animation:\s*([a-zA-Z][\w-]*)/g)].map((m) => m[1]).filter((n) => n !== 'none'));
    for (const name of used) expect(defined, `@keyframes ${name}`).toContain(name);
  });

  it('"reduce motion" turns animations, delays and smooth opening off', () => {
    const reduce = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
    expect(reduce).toMatch(/animation-duration:\.001ms!important/);
    expect(reduce).toMatch(/animation-delay:0s!important/);
    expect(reduce).toMatch(/transition-duration:\.001ms!important/);
    expect(reduce).toMatch(/details::details-content\{transition:none!important\}/);
  });

  it('windows close through the animation, not at once', () => {
    for (const f of ['Broker.tsx', 'Importer.tsx', 'App.tsx', 'ShiftPop.tsx']) expect(src(f)).toMatch(/useClosing\(/);
    expect(css).toMatch(/\.overlay\.closing\{/);
  });

  it('the destination comes out when the truck field is pressed, not when it merely gets the cursor', () => {
    const r = src('RoutePanel.tsx');
    expect(r).toMatch(/onPointerDown=\{reveal\}/);
    expect(r).not.toMatch(/setOpened\(false\)/); // nothing folds it back: a new order makes the step anew
    expect(src('App.tsx')).toMatch(/<RouteStep key=\{orderN\}/);
    const key = (k: string, m: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}) =>
      opensNext({ key: k, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...m });
    expect(['D', '3', 'Enter', 'Tab'].map((k) => key(k))).toEqual([true, true, true, true]);
    expect([key('Tab', { shiftKey: true }), key('Escape'), key('Shift'), key('c', { metaKey: true }), key('c', { ctrlKey: true })]).toEqual([false, false, false, false, false]);
  });

  it('the route is drawn in by length on the map, measured like MapLibre (Web Mercator)', () => {
    const c = mercatorCum([[0, 0], [0, 1], [0, 3]]);
    expect(c).toEqual([0, 1, 3]); // along the equator: degrees of longitude
    const north = mercatorCum([[60, 0], [61, 0]])[1];
    expect(north).toBeGreaterThan(1.9); // a degree of latitude is longer on the map up north
    expect(north).toBeLessThan(2.1);
  });
});

describe('broker message', () => {
  it('only one big Copy button: no Telegram, WhatsApp or e-mail links', () => {
    const b = src('Broker.tsx');
    expect(b).not.toMatch(/t\.me\/|wa\.me\/|mailto:/);
    expect(b).toMatch(/className=\{`primary big bkCopy/);
  });
});
