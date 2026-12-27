import { applyOps, diffOps, FLAGS, match, mayHide, newId, subjectSpans, textOf, toChars, toRuns, type Block, type BlockType, type Ch } from './core';

/**
 * The text of a list on the page. `blocks` is the truth; the page is only its picture. Plain typing is left to the
 * browser (it is the quickest) and read back letter by letter; everything else (Enter, paste, bold, hiding) changes
 * `blocks` and is drawn again. Text goes in with textContent only, never as markup.
 */
export interface Pos { i: number; o: number }
export interface Sel { text: string; hidden: string[] | null; owner: string; mayChange: boolean; flags: string; type: BlockType; /** the cursor is in an e-mail subject */ subj: boolean }
interface Step { before: Block[]; after: Block[]; sel: [Pos, Pos] | null; typing: number; id: string }
/** The crossed-out eye after a hidden piece: who hid it and for whom. */
export interface Eye { from: string; to: string[]; x: number; y: number }
interface Hooks { grip: string; eye: (e: Eye | null) => void; change: () => void; sel: (s: Sel | null) => void; copy: (text: string, at: DOMRect) => void; name: (id: string) => string; when: (ms: number) => string }

const START: Record<string, BlockType> = { '#': 'h1', '##': 'h2', '-': 'li', '*': 'li', '[]': 'ck', '[ ]': 'ck', '>': 'qt' };
const MD = /^(##|#|-|\*|\[ ?\]|>) /;
const css = (id: string) => (/^[a-z]+$/.test(id) ? `by-${id}` : 'by-x');
type Span = [number, number];
const kind = (c: string | undefined) => (!c || /\s/.test(c) ? 0 : /[\p{L}\p{N}]/u.test(c) ? 1 : 2);
/** How near to the end of a subject the pointer must be for the grip: px into the subject and px outside it. */
const INTO = 10, OUT = 5;
/** The nearest place where a word or a sign begins or ends: nobody has to hit the very letter. */
function snap(t: string, o: number) {
  for (let d = 0; d <= t.length; d++) for (const x of [o + d, o - d]) if (x >= 0 && x <= t.length && (x === 0 || x === t.length || kind(t[x - 1]) !== kind(t[x]))) return x;
  return o;
}
/** What the next letter takes over from the one before it: not the mark of a subject when that ends here. */
const carry = (like?: Ch, then?: Ch) => [...(like?.f ?? '')].filter((x) => !'mn'.includes(x) || then?.f.includes(x)).join('');
const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/[\n\r\u200b]/g, '');

export class Editor {
  blocks: Block[] = [];
  private past: Step[] = [];
  private future: Step[] = [];
  private next = ''; // looks switched on for the next letter
  private composing = false;
  private off: (() => void)[] = [];
  private closed = false;
  private over: Element | null = null; // the eye under the pointer
  private grips = [0, 1].map((n) => { const g = document.createElement('i'); g.className = `subGrip g${n}`; g.hidden = true; return g; });
  private near: { ln: HTMLElement; b: Block; span: Span; n: number } | null = null; // the subject and its end the grip stands at
  private dragging = false;
  private drawn = new WeakMap<Element, Block>(); // what a line shows, so that untouched lines cost nothing

  constructor(readonly el: HTMLElement, public me: string, private h: Hooks) {
    const on = <K extends string>(t: EventTarget, k: K, f: (e: any) => void) => { t.addEventListener(k, f); this.off.push(() => t.removeEventListener(k, f)); };
    on(el, 'beforeinput', (e: InputEvent) => this.before(e));
    on(el, 'input', () => { if (!this.composing) this.read(); });
    on(el, 'compositionstart', () => { this.composing = true; });
    on(el, 'compositionend', () => { this.composing = false; this.read(); });
    on(el, 'keydown', (e: KeyboardEvent) => this.key(e));
    on(el, 'paste', (e: ClipboardEvent) => { e.preventDefault(); this.insert(e.clipboardData?.getData('text/plain') ?? ''); });
    for (const k of ['copy', 'cut'] as const) on(el, k, (e: ClipboardEvent) => {
      const s = this.sel();
      if (!s || this.same(s)) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', this.textIn(s));
      if (k === 'cut' && !this.closed) this.replace(s, ['']);
    });
    on(el, 'drop', (e: Event) => e.preventDefault());
    on(el, 'mousedown', (e: MouseEvent) => {
      const ln = (e.target as HTMLElement).closest<HTMLElement>('.ln.t-ck');
      if (!ln || this.closed || e.clientX - ln.getBoundingClientRect().left > parseFloat(getComputedStyle(ln).paddingLeft)) return;
      e.preventDefault();
      this.toggleDone(ln.dataset.id!);
    });
    on(el, 'click', (e: MouseEvent) => {
      const s = (e.target as HTMLElement).closest<HTMLElement>('.subj');
      if (s && getSelection()?.isCollapsed !== false) this.h.copy(s.textContent ?? '', s.getBoundingClientRect());
    });
    this.grips.forEach((g, n) => {
      g.title = h.grip;
      el.parentElement?.append(g);
      on(g, 'mousedown', (e: MouseEvent) => e.preventDefault());
      on(g, 'mouseleave', () => { if (!this.dragging) this.hideGrips(); });
      on(g, 'pointerdown', (e: PointerEvent) => { e.preventDefault(); if (e.button === 0) this.drag(n, e); });
    });
    on(el, 'mousemove', (e: MouseEvent) => {
      this.reach(e);
      const x = (e.target as HTMLElement).closest<HTMLElement>('.eye'), r = x ? [...x.getClientRects()].pop() : undefined;
      const w = x ? parseFloat(getComputedStyle(x).paddingRight) : 0;
      this.look(x && r && e.clientX >= r.right - w && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom ? x : null, r, w);
    });
    on(el, 'mouseleave', (e: MouseEvent) => { this.look(null); if (!this.dragging && !this.grips.includes(e.relatedTarget as HTMLElement)) this.hideGrips(); });
    if (el.parentElement) on(el.parentElement, 'scroll', () => this.look(null));
    on(document, 'selectionchange', () => { if (el.contains(getSelection()?.anchorNode ?? null)) this.tell(); });
  }
  private look(x: HTMLElement | null, r?: DOMRect, w = 0) {
    if (x === this.over) return;
    this.over = x;
    this.el.classList.toggle('onEye', !!x);
    this.h.eye(x && r ? { from: x.dataset.o ?? '', to: (x.dataset.w ?? '').split(','), x: r.right - w / 2, y: r.top } : null);
  }

  // ---- the edges of a subject: pull one to say by hand where the subject begins or ends ----
  /** Only the end next to the pointer gets its grip, and only while the pointer is there: else the text is just light blue. */
  private reach(e: MouseEvent) {
    if (this.dragging) return;
    const ln = (e.target as HTMLElement).closest<HTMLElement>('.ln');
    if (ln && !this.closed && !e.buttons) for (const s of ln.querySelectorAll<HTMLElement>('.subj')) {
      const all = [...s.getClientRects()].filter((r) => r.width > 0);
      const n = [all[0], all[all.length - 1]].findIndex((r, k) => {
        const into = r && (k ? r.right - e.clientX : e.clientX - r.left);
        return r && into >= -OUT && into <= INTO && e.clientY >= r.top && e.clientY <= r.bottom;
      });
      if (n < 0) continue;
      const b = this.blocks.find((x) => x.id === ln.dataset.id), span = b && this.spans(b).find((x) => String(x[0]) === s.dataset.n);
      if (!b || !span) break;
      this.near = { ln, b, span, n };
      return this.setGrips(ln);
    }
    if (this.near) this.hideGrips();
  }
  /** The text was drawn again: the grips stay if the subject is still there. */
  private keepGrips() {
    if (!this.near) return;
    const { ln, span, n } = this.near, b = this.blocks.find((x) => x.id === ln.dataset.id);
    const now = this.dragging ? span : b && this.spans(b).find((x) => x[0] === span[0]);
    if (!b || !now || !ln.isConnected) return this.hideGrips();
    if (!this.dragging) this.near = { ln, b, span: now, n };
    this.setGrips(ln);
  }
  private hideGrips() { this.near = null; this.el.querySelectorAll('.subj.near').forEach((s) => s.classList.remove('near')); this.grips.forEach((g) => { g.hidden = true; }); }
  /** The grips stand in the scrolling paper, so they move with the text. */
  private setGrips(ln: HTMLElement) {
    const s = this.near && ln.querySelector<HTMLElement>(`.subj[data-n="${this.near.span[0]}"]`), paper = this.el.parentElement;
    if (!s || !paper) return this.hideGrips();
    if (!s.classList.contains('near')) { this.el.querySelectorAll('.subj.near').forEach((x) => x.classList.remove('near')); s.classList.add('near'); }
    const all = [...s.getClientRects()].filter((r) => r.width > 0), at = paper.getBoundingClientRect();
    [all[0], all[all.length - 1]].forEach((r, n) => {
      const g = this.grips[n];
      g.hidden = !r || n !== this.near?.n;
      if (g.hidden) return;
      g.style.left = `${(n ? r.right - INTO : r.left - OUT) - at.left + paper.scrollLeft}px`;
      g.style.top = `${r.top - at.top + paper.scrollTop}px`;
      g.style.height = `${r.height}px`;
    });
  }
  /** The letter of this line that is nearest to the pointer. */
  private spot(ln: HTMLElement, x: number, y: number): number | null {
    const r = ln.getBoundingClientRect(), c = getComputedStyle(ln);
    x = Math.max(r.left + parseFloat(c.paddingLeft) + 1, Math.min(r.right - parseFloat(c.paddingRight) - 1, x));
    y = Math.max(r.top + parseFloat(c.paddingTop) + 3, Math.min(r.bottom - parseFloat(c.paddingBottom) - 3, y));
    const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    const p = d.caretPositionFromPoint?.(x, y), q = p ? null : document.caretRangeFromPoint?.(x, y);
    const at = p ? this.pos(p.offsetNode, p.offset) : q ? this.pos(q.startContainer, q.startOffset) : null;
    return at && this.el.children[at.i] === ln ? at.o : null;
  }
  private drag(n: number, from: PointerEvent) {
    const was = this.near;
    if (!was || this.closed) return;
    const { ln, b, span } = was, t = textOf(b.r), stop = new AbortController(), o = { signal: stop.signal };
    let now: Span = span, moved = false;
    this.dragging = true;
    document.documentElement.classList.add('gripping');
    const end = (keep: boolean) => {
      stop.abort();
      this.dragging = false;
      document.documentElement.classList.remove('gripping');
      this.hideGrips();
      this.drawn.delete(ln);
      const cur = this.blocks.find((x) => x.id === b.id); // someone may have changed the line meanwhile
      if (keep && cur && (now[0] !== span[0] || now[1] !== span[1]) && textOf(cur.r) === t) this.commit(this.blocks.map((x) => (x === cur ? this.marked(cur, now) : x)), this.sel()); else this.draw();
    };
    window.addEventListener('pointermove', (e) => {
      if (!e.buttons) return end(true);
      const cur = this.blocks.find((q) => q.id === b.id);
      if (!cur || textOf(cur.r) !== t) return end(false); // someone has just changed this very line
      moved ||= Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 3;
      if (!moved) return;
      const p = this.spot(ln, e.clientX, e.clientY);
      if (p === null) return;
      let [x, y] = span;
      if (n) y = Math.max(snap(t, p), x + 1); else x = Math.min(snap(t, p), y - 1);
      while (x < y - 1 && /[\s/]/.test(t[x])) x++; // never begins or ends with the //
      while (y > x + 1 && /[\s/]/.test(t[y - 1])) y--;
      if (x === now[0] && y === now[1]) return;
      now = [x, y];
      this.near = { ln, b, span: now, n };
      this.paint(ln, this.marked(b, now), b.r[0]?.by);
      this.setGrips(ln);
    }, o);
    window.addEventListener('pointerup', (e) => {
      end(true);
      if (moved) return;
      // only a click: on the subject it copies, right beside it the cursor goes there, as if there were no grip
      const s = ln.querySelector<HTMLElement>(`.subj[data-n="${span[0]}"]`), p = this.spot(ln, e.clientX, e.clientY);
      if (s && [...s.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) this.h.copy(s.textContent ?? '', s.getBoundingClientRect());
      else if (p !== null) { const i = this.blocks.findIndex((x) => x.id === b.id); this.el.focus(); this.place({ i, o: p }); }
    }, o);
    window.addEventListener('pointercancel', () => end(false), o);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') end(false); }, o);
  }
  private spans(b: Block): Span[] { return subjectSpans(textOf(b.r), b.m, b.r); }
  /** The line with exactly this piece as a subject (or, `off`, as none); other subjects it touches give way. */
  private marked(b: Block, [x, y]: Span, off = false): Block {
    const old = this.spans(b).filter(([p, q]) => p < y && x < q), inside = (i: number, l: Span[]) => l.some(([p, q]) => i >= p && i < q);
    return { ...b, r: toRuns(toChars(b.r).map((c, i) => {
      const on = i >= x && i < y;
      if (!on && !inside(i, old)) return c;
      const f = c.f.replace(/[mn]/g, '');
      return { ...c, f: on ? f + (off ? 'n' : 'm') : f };
    })) };
  }
  /** The button: the chosen text is a subject; pressed in a subject, it is none; pressed again, the rules decide. */
  subject(): boolean {
    const s = this.sel();
    if (!s || this.closed) return false;
    const [a, z] = s;
    let done = false;
    const next = this.blocks.map((b, i) => {
      if (i < a.i || i > z.i) return b;
      const t = textOf(b.r), c = toChars(b.r), spans = this.spans(b);
      let x = i === a.i ? a.o : 0, y = i === z.i ? z.o : t.length;
      if (this.same(s)) {
        const at = spans.find(([p, q]) => x >= p && x <= q);
        if (at) { done = true; return this.marked(b, at, true); }
        if (!(c[x]?.f.includes('n') || c[x - 1]?.f.includes('n'))) return b;
        done = true;
        return { ...b, r: toRuns(c.map((k) => ({ ...k, f: k.f.replace('n', '') }))) };
      }
      while (x < y && !kind(t[x])) x++;
      while (y > x && !kind(t[y - 1])) y--;
      if (x === y) return b;
      done = true;
      return this.marked(b, [x, y], spans.some(([p, q]) => p === x && q === y));
    });
    if (done) this.commit(next, s);
    return done;
  }
  destroy() { this.grips.forEach((g) => g.remove()); this.look(null); this.off.forEach((f) => f()); this.el.replaceChildren(); }

  // ---- drawing ----
  load(blocks: Block[]) { this.past = []; this.future = []; this.blocks = blocks; this.fill(); this.draw(); }
  private fill() { if (!this.blocks.length) this.blocks = [{ id: newId(), t: 'p', r: [], at: Date.now() }]; }

  /** The list is no longer there for me: it can be read and copied, but not written into nowhere. */
  lock() { this.closed = true; this.el.contentEditable = 'false'; }

  draw() {
    const list = this.blocks;
    const have = new Map([...this.el.children].map((c) => [(c as HTMLElement).dataset.id, c as HTMLElement]));
    let who = '';
    list.forEach((b, i) => {
      let ln = have.get(b.id);
      if (!ln) { ln = document.createElement('div'); ln.dataset.id = b.id; }
      have.delete(b.id);
      if (this.el.children[i] !== ln) this.el.insertBefore(ln, this.el.children[i] ?? null);
      const names = [...new Set(b.r.map((r) => r.by))];
      const label = names.map(this.h.name).join(', ');
      const cls = `ln t-${b.t}${b.d ? ' done' : ''} ${css(names[0] ?? '')}${label === who ? ' same' : ''}${list.length === 1 && !b.r.length ? ' first' : ''}`;
      if (ln.className !== cls) ln.className = cls;
      if (label) who = label;
      if (ln.dataset.who !== label) ln.dataset.who = label;
      const at = label ? this.h.when(b.at) : '';
      if (ln.dataset.at !== at) ln.dataset.at = at;
      // a line whose subject is being pulled shows where it is now, also when a save or another person draws the text again
      const held = this.dragging && this.near?.b.id === b.id && textOf(this.near.b.r) === textOf(b.r) ? this.near.span : null;
      this.paint(ln, held ? this.marked(b, held) : b, names[0]);
    });
    have.forEach((c) => c.remove());
    this.keepGrips();
  }

  private paint(ln: HTMLElement, b: Block, first: string | undefined) {
    if (this.drawn.get(ln) === b) return;
    this.drawn.set(ln, b);
    const box = document.createElement('div'), text = textOf(b.r), spans = subjectSpans(text, b.m, b.r);
    let at = 0;
    b.r.forEach((r, k) => {
      const then = b.r[k + 1], last = !!r.w && !(then?.w === r.w && then.o === r.o);
      // a piece is cut where a subject begins or ends
      for (let a = 0; a < r.s.length;) {
        const s = spans.find(([x, y]) => at + a < y && at + r.s.length > x);
        const inside = s && at + a >= s[0];
        const e = Math.min(r.s.length, s ? (inside ? s[1] : s[0]) - at : r.s.length);
        const x = document.createElement('span');
        x.className = ['r', ...[...(r.f ?? '')].map((f) => `f${f}`), ...(r.w ? ['pv'] : []), ...(last && e === r.s.length ? ['eye'] : []), ...(r.by !== first ? ['by', css(r.by)] : [])].join(' ');
        if (last && e === r.s.length) { x.dataset.o = r.o; x.dataset.w = r.w; } else if (r.by !== first) x.title = this.h.name(r.by);
        x.textContent = r.s.slice(a, e);
        let to: HTMLElement = box;
        if (inside) {
          const open = box.lastElementChild as HTMLElement | null;
          if (open?.dataset.n === String(s[0])) to = open;
          else { to = document.createElement('span'); to.className = 'subj'; to.dataset.n = String(s[0]); box.append(to); }
        }
        to.append(x);
        a = e;
      }
      at += r.s.length;
    });
    if (!text) box.append(document.createElement('br'));
    if (ln.innerHTML !== box.innerHTML) ln.replaceChildren(...box.childNodes);
  }

  // ---- the cursor ----
  private pos(node: Node, off: number): Pos | null {
    if (node === this.el) {
      const c = this.el.children;
      return off < c.length ? { i: off, o: 0 } : { i: c.length - 1, o: c[c.length - 1]?.textContent?.length ?? 0 };
    }
    const ln = (node instanceof Element ? node : node.parentElement)?.closest('.ln');
    if (!ln || ln.parentElement !== this.el) return null;
    const r = document.createRange();
    r.setStart(ln, 0);
    r.setEnd(node, off);
    return { i: [...this.el.children].indexOf(ln), o: r.toString().length };
  }
  sel(): [Pos, Pos] | null {
    const s = getSelection();
    if (!s?.rangeCount || !this.el.contains(s.anchorNode) || !this.el.contains(s.focusNode)) return null;
    const r = s.getRangeAt(0), a = this.pos(r.startContainer, r.startOffset), b = this.pos(r.endContainer, r.endOffset);
    return a && b ? [a, b] : null;
  }
  private same = ([a, b]: [Pos, Pos]) => a.i === b.i && a.o === b.o;
  private point({ i, o }: Pos): [Node, number] {
    const ln = this.el.children[Math.min(i, this.el.children.length - 1)];
    const w = document.createTreeWalker(ln, NodeFilter.SHOW_TEXT);
    let last: Node | null = null;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const l = n.textContent!.length;
      if (o <= l) return [n, o];
      o -= l;
      last = n;
    }
    return last ? [last, last.textContent!.length] : [ln, 0];
  }
  place(a: Pos, b = a) {
    const s = getSelection(), r = document.createRange();
    r.setStart(...this.point(a));
    r.setEnd(...this.point(b));
    s?.removeAllRanges();
    s?.addRange(r);
  }
  /** The chosen letters, line by line. */
  private each([a, b]: [Pos, Pos], f: (x: Ch) => Ch): Block[] {
    return this.blocks.map((l, i) => {
      if (i < a.i || i > b.i) return l;
      const c = toChars(l.r), from = i === a.i ? a.o : 0, to = i === b.i ? b.o : c.length;
      return to > from ? { ...l, r: toRuns(c.map((x, n) => (n >= from && n < to ? f(x) : x))) } : l;
    });
  }
  private letters(s: [Pos, Pos]): Ch[] { const out: Ch[] = []; this.each(s, (x) => { out.push(x); return x; }); return out; }
  private textIn([a, b]: [Pos, Pos]) {
    return this.blocks.slice(a.i, b.i + 1).map((l, n, all) => textOf(l.r).slice(n === 0 ? a.o : 0, n === all.length - 1 ? b.o : undefined)).join('\n');
  }
  /** With only the cursor in a hidden piece, the whole piece is meant. */
  private hiddenAt(s: [Pos, Pos]): [Pos, Pos] | null {
    const c = toChars(this.blocks[s[0].i]?.r ?? []), o = s[0].o, x = c[o]?.w ? c[o] : c[o - 1];
    if (!x?.w) return null;
    const ok = (y?: Ch) => !!y && y.w === x.w && y.o === x.o;
    let a = c.indexOf(x), b = a + 1;
    while (ok(c[a - 1])) a--;
    while (ok(c[b])) b++;
    return [{ i: s[0].i, o: a }, { i: s[0].i, o: b }];
  }
  private tell() {
    const s = this.sel();
    if (!s || !this.blocks[s[0].i]) return this.h.sel(null);
    const r = this.same(s) ? this.hiddenAt(s) : s, l = r ? this.letters(r) : [];
    const hid = l.filter((x) => x.w), left = toChars(this.blocks[s[0].i].r)[s[0].o - 1];
    const chosen = this.same(s) ? (left ? [left] : []) : l;
    this.h.sel({
      text: r ? this.textIn(r).replace(/\s+/g, ' ').trim() : '', type: this.blocks[s[0].i].t,
      hidden: hid.length ? [...new Set(hid.flatMap((x) => x.w.split(',')))] : null, owner: hid[0]?.o ?? '',
      mayChange: l.some((x) => mayHide(x, this.me)),
      subj: this.spans(this.blocks[s[0].i]).some(([p, q]) => s[0].o >= p && (s[1].i > s[0].i ? q : s[1].o) <= q),
      flags: [...'bishc'].filter((f) => (chosen.length > 0 && chosen.every((x) => x.f.includes(f))) !== (this.same(s) && this.next.includes(f))).join(''),
    });
  }

  // ---- changes ----
  private commit(next: Block[], cur: Pos | [Pos, Pos] | null, typing = '') {
    const before = this.blocks, now = Date.now();
    const changed = new Set(before);
    next = next.map((b) => (changed.has(b) ? b : { ...b, at: now }));
    const top = this.past[this.past.length - 1];
    if (typing && top?.id === typing && now - top.typing < 1200) { top.after = next; top.typing = now; } else this.past.push({ before, after: next, sel: this.sel(), typing: typing ? now : 0, id: typing });
    if (this.past.length > 200) this.past.shift();
    this.future = [];
    this.blocks = next;
    this.draw();
    if (cur) { if (Array.isArray(cur)) this.place(...cur); else this.place(cur); }
    this.tell();
    this.h.change();
  }
  private step(from: Step[], to: Step[], back: boolean) {
    const s = from.pop();
    if (!s) return;
    // only my own change is taken back: what others wrote since stays
    const ops = back ? diffOps(s.after, s.before) : diffOps(s.before, s.after);
    this.blocks = applyOps(this.blocks, ops, this.me, Date.now(), { trust: true, all: true }).blocks;
    this.fill();
    to.push(s);
    this.draw();
    const i = Math.min(s.sel?.[0].i ?? 0, this.blocks.length - 1);
    this.place({ i, o: Math.min(back ? s.sel?.[0].o ?? 0 : 1e9, textOf(this.blocks[i].r).length) });
    this.tell();
    this.h.change();
  }
  undo() { this.step(this.past, this.future, true); }
  redo() { this.step(this.future, this.past, false); }

  private mk = (s: string, like?: Ch, f = like?.f ?? ''): Ch[] => s.split('').map((c) => ({ c, f, by: this.me, w: like?.w ?? '', o: like?.o ?? '' }));

  /** The chosen part (or nothing) becomes these lines of plain text. */
  replace([a, b]: [Pos, Pos], lines: string[]) {
    const A = this.blocks[a.i], B = this.blocks[b.i];
    const left = toChars(A.r).slice(0, a.o), right = toChars(B.r).slice(b.o), like = left[left.length - 1];
    const parts = lines.map((s) => clean(s).replace(/\t/g, ' '));
    const type = (s: string, was: BlockType): [string, BlockType] => { const m = MD.exec(s); return m ? [s.slice(m[0].length), START[m[1]]] : [s, was]; };
    const many = parts.length > 1;
    const out = parts.map((s, n): Block => {
      const [txt, t] = many && (n > 0 || !left.length) ? type(s, n === 0 ? A.t : A.t === 'li' || A.t === 'ck' ? A.t : 'p') : [s, n === 0 ? A.t : 'p'];
      const c = [...(n === 0 ? left : []), ...this.mk(txt, n === 0 && like?.w ? like : undefined, n === 0 ? carry(like, right[0]) : ''), ...(n === parts.length - 1 ? right : [])];
      return n === 0 ? { ...A, t, r: toRuns(c) } : { id: newId(), t, r: toRuns(c), at: Date.now() };
    });
    const last = out[out.length - 1];
    this.commit([...this.blocks.slice(0, a.i), ...out, ...this.blocks.slice(b.i + 1)], { i: a.i + out.length - 1, o: textOf(last.r).length - right.length });
  }
  insert(text: string) {
    const s = this.sel();
    if (!s || this.closed || !text) return;
    this.replace(s, text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').slice(0, 300));
  }
  private enter(s: [Pos, Pos]) {
    if (!this.same(s)) { this.replace(s, ['']); s = this.sel() ?? s; }
    const { i, o } = s[0], b = this.blocks[i], c = toChars(b.r);
    if (!c.length && b.t !== 'p') return this.commit(this.blocks.map((x) => (x === b ? { ...b, t: 'p' as const, d: false } : x)), { i, o: 0 });
    const t: BlockType = b.t === 'h1' || b.t === 'h2' ? 'p' : b.t;
    const fresh = (r: Ch[]): Block => ({ id: newId(), t, r: toRuns(r), at: Date.now() });
    const two = o === 0 && c.length ? [fresh([]), b] : [{ ...b, r: toRuns(c.slice(0, o)) }, fresh(c.slice(o))];
    this.commit([...this.blocks.slice(0, i), ...two, ...this.blocks.slice(i + 1)], { i: i + 1, o: 0 });
  }
  /** Line i goes to the end of the one above. */
  private join(i: number) {
    const a = this.blocks[i - 1], b = this.blocks[i], o = textOf(a.r).length;
    if (!o) return this.commit(this.blocks.filter((x) => x !== a), { i: i - 1, o: 0 });
    this.commit([...this.blocks.slice(0, i - 1), { ...a, r: toRuns([...toChars(a.r), ...toChars(b.r)]) }, ...this.blocks.slice(i + 1)], { i: i - 1, o });
  }

  private before(e: InputEvent) {
    const s = this.sel(), k = e.inputType;
    if (this.closed || !s) { e.preventDefault(); return; }
    if (k === 'insertParagraph' || k === 'insertLineBreak') { e.preventDefault(); this.enter(s); return; }
    if (k.startsWith('format') || k.startsWith('history') || k === 'insertFromDrop' || k === 'insertFromPaste' || k === 'deleteByDrag') { e.preventDefault(); return; }
    if (this.composing || k === 'insertCompositionText') return;
    if (!this.same(s)) {
      if (k.startsWith('delete')) { e.preventDefault(); this.replace(s, ['']); } else if (k === 'insertText' && e.data) { e.preventDefault(); this.replace(s, [e.data]); }
      return;
    }
    const { i, o } = s[0], b = this.blocks[i];
    if (k.startsWith('delete') && k.endsWith('Backward') && o === 0) {
      e.preventDefault();
      if (b.t !== 'p') this.commit(this.blocks.map((x) => (x === b ? { ...b, t: 'p' as const, d: false } : x)), { i, o: 0 }); else if (i > 0) this.join(i);
    } else if (k.startsWith('delete') && k.endsWith('Forward') && o === textOf(b.r).length) {
      e.preventDefault();
      if (i < this.blocks.length - 1) this.join(i + 1);
    }
  }

  /** What the browser typed into the line with the cursor. */
  private read() {
    const p = this.sel()?.[0];
    const kids = [...this.el.children] as HTMLElement[];
    if (!p || kids.length !== this.blocks.length || kids.some((c, i) => c.dataset.id !== this.blocks[i].id)) { this.drawn = new WeakMap(); this.draw(); return; }
    const b = this.blocks[p.i], old = textOf(b.r), now = clean(kids[p.i].textContent ?? ''), c = toChars(b.r);
    this.drawn.delete(kids[p.i]);
    if (now === old) { this.draw(); return; }
    let a = 0, z = 0;
    const n = now.length - old.length;
    // letters typed before the cursor are exactly those, even between the same letters
    if (n > 0 && old.slice(0, p.o - n) === now.slice(0, p.o - n) && old.slice(p.o - n) === now.slice(p.o)) { a = p.o - n; z = old.length - a; } else {
      while (a < old.length && a < now.length && old[a] === now[a]) a++;
      while (z < old.length - a && z < now.length - a && old[old.length - 1 - z] === now[now.length - 1 - z]) z++;
    }
    const like = c[a - 1], add = now.slice(a, now.length - z);
    let f = carry(like, c[c.length - z]);
    for (const x of this.next) f = f.includes(x) ? f.replace(x, '') : f + x;
    this.next = '';
    let r = [...c.slice(0, a), ...this.mk(add, like, [...FLAGS].filter((x) => f.includes(x)).join('')), ...c.slice(c.length - z)];
    let t = b.t, o = p.o;
    const m = add === ' ' ? MD.exec(now) : null;
    if (m && o === m[0].length) { t = START[m[1]]; r = r.slice(o); o = 0; }
    this.commit(this.blocks.map((x) => (x === b ? { ...b, t, r: toRuns(r) } : x)), { i: p.i, o }, m ? '' : b.id);
  }

  private key(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    // by the place of the key, so that it also works with the Russian layout
    const f = ({ KeyB: 'b', KeyI: 'i' } as Record<string, string>)[e.code];
    if (f) { e.preventDefault(); this.flag(f); } else if (e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); } else if (e.code === 'KeyY') { e.preventDefault(); this.redo(); }
  }

  // ---- the buttons ----
  flag(f: string) {
    const s = this.sel();
    if (!s || this.closed) return;
    if (this.same(s)) { this.next = this.next.includes(f) ? this.next.replace(f, '') : this.next + f; this.tell(); return; }
    const on = this.letters(s).every((x) => x.f.includes(f));
    this.commit(this.each(s, (x) => ({ ...x, f: [...FLAGS].filter((y) => (y === f ? !on : x.f.includes(y))).join('') })), s);
  }
  type(t: BlockType) {
    const s = this.sel();
    if (!s || this.closed) return;
    const [a, b] = s, end = b.i > a.i && b.o === 0 ? b.i - 1 : b.i;
    const all = this.blocks.slice(a.i, end + 1).every((x) => x.t === t);
    this.commit(this.blocks.map((x, i) => (i >= a.i && i <= end ? { ...x, t: all ? 'p' as const : t, d: false } : x)), s);
  }
  private toggleDone(id: string) { this.commit(this.blocks.map((x) => (x.id === id ? { ...x, d: !x.d } : x)), null); }
  /** The chosen text is seen only by these people (and its writers); nobody named = by all. */
  hide(who: string[]): boolean {
    let s = this.sel();
    if (s && this.same(s)) s = this.hiddenAt(s);
    if (!s || this.closed) return false;
    const w = [...who].sort().join(',');
    this.commit(this.each(s, (x) => (mayHide(x, this.me) ? { ...x, w, o: w ? this.me : '' } : x)), s);
    return true;
  }

  /** The newest text from the server, with what I typed since `sent` put on top; the cursor stays at its letter. */
  receive(list: Block[], sent: Block[]) {
    const mine = diffOps(sent, this.blocks), s = this.sel(), old = this.blocks, top = this.past[this.past.length - 1];
    if (top) top.typing = 0; // Undo of what I type next must not reach back over this
    this.blocks = mine.length ? applyOps(list, mine, this.me, Date.now(), { trust: true, all: true }).blocks : list;
    this.fill();
    if (this.composing) return; // drawn when the letter is finished
    const keep = s?.map((p) => {
      const i = this.blocks.findIndex((b) => b.id === old[p.i]?.id);
      if (i < 0) return { i: Math.min(p.i, this.blocks.length - 1), o: 0 };
      const was = textOf(old[p.i].r), now = textOf(this.blocks[i].r);
      if (was === now) return { i, o: p.o };
      const m = match(was, now);
      let o = 0;
      m.forEach((x, n) => { if (x >= 0 && x < p.o) o = n + 1; });
      return { i, o };
    });
    this.draw();
    if (keep && s) { const n = this.sel(); if (!n || n[0].i !== keep[0].i || n[0].o !== keep[0].o || n[1].i !== keep[1].i || n[1].o !== keep[1].o) this.place(keep[0], keep[1]); }
  }
}
