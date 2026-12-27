import { applyOps, diffOps, match, mayHide, newId, subjectSpans, textOf, toChars, toRuns, viewFor, type Block, type BlockType, type Ch } from './core';

/**
 * The text of a list on the page. `blocks` is the truth; the page is only its picture. Plain typing is left to the
 * browser (it is the quickest) and read back letter by letter; everything else (Enter, paste, bold, hiding) changes
 * `blocks` and is drawn again. Text goes in with textContent only, never as markup.
 */
export interface Pos { i: number; o: number }
export interface Sel { text: string; hidden: string[] | null; owner: string; mayChange: boolean; flags: string; type: BlockType }
interface Step { before: Block[]; after: Block[]; sel: [Pos, Pos] | null; typing: number; id: string }
/** The crossed-out eye after a hidden piece: who hid it and for whom. */
export interface Eye { from: string; to: string[]; x: number; y: number }
interface Hooks { eye: (e: Eye | null) => void; change: () => void; sel: (s: Sel | null) => void; copy: (text: string, at: DOMRect) => void; name: (id: string) => string; when: (ms: number) => string }

const START: Record<string, BlockType> = { '#': 'h1', '##': 'h2', '-': 'li', '*': 'li', '[]': 'ck', '[ ]': 'ck', '>': 'qt' };
const MD = /^(##|#|-|\*|\[ ?\]|>) /;
const css = (id: string) => (/^[a-z]+$/.test(id) ? `by-${id}` : 'by-x');
const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/[\n\r\u200b]/g, '');

export class Editor {
  blocks: Block[] = [];
  private past: Step[] = [];
  private future: Step[] = [];
  private next = ''; // looks switched on for the next letter
  private composing = false;
  private as: string | null = null; // looking with someone else's eyes: read only
  private off: (() => void)[] = [];
  private closed = false;
  private over: Element | null = null; // the eye under the pointer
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
      if (k === 'cut' && !this.as) this.replace(s, ['']);
    });
    on(el, 'drop', (e: Event) => e.preventDefault());
    on(el, 'mousedown', (e: MouseEvent) => {
      const ln = (e.target as HTMLElement).closest<HTMLElement>('.ln.t-ck');
      if (!ln || this.as || e.clientX - ln.getBoundingClientRect().left > parseFloat(getComputedStyle(ln).paddingLeft)) return;
      e.preventDefault();
      this.toggleDone(ln.dataset.id!);
    });
    on(el, 'click', (e: MouseEvent) => {
      const s = (e.target as HTMLElement).closest<HTMLElement>('.subj');
      if (s && getSelection()?.isCollapsed !== false) this.h.copy(s.textContent ?? '', s.getBoundingClientRect());
    });
    on(el, 'mousemove', (e: MouseEvent) => {
      const x = (e.target as HTMLElement).closest<HTMLElement>('.eye'), r = x ? [...x.getClientRects()].pop() : undefined;
      const w = x ? parseFloat(getComputedStyle(x).paddingRight) : 0;
      this.look(x && r && e.clientX >= r.right - w && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom ? x : null, r, w);
    });
    on(el, 'mouseleave', () => this.look(null));
    if (el.parentElement) on(el.parentElement, 'scroll', () => this.look(null));
    on(document, 'selectionchange', () => { if (el.contains(getSelection()?.anchorNode ?? null)) this.tell(); });
  }
  private look(x: HTMLElement | null, r?: DOMRect, w = 0) {
    if (x === this.over) return;
    this.over = x;
    this.el.classList.toggle('onEye', !!x);
    this.h.eye(x && r ? { from: x.dataset.o ?? '', to: (x.dataset.w ?? '').split(','), x: r.right - w / 2, y: r.top } : null);
  }
  destroy() { this.look(null); this.off.forEach((f) => f()); this.el.replaceChildren(); }

  // ---- drawing ----
  load(blocks: Block[]) { this.past = []; this.future = []; this.blocks = blocks; this.fill(); this.draw(); }
  private fill() { if (!this.blocks.length) this.blocks = [{ id: newId(), t: 'p', r: [], at: Date.now() }]; }
  lookAs(who: string | null) { this.as = who; this.el.contentEditable = who || this.closed ? 'false' : 'true'; this.draw(); }

  /** The list is no longer there for me: it can be read and copied, but not written into nowhere. */
  lock() { this.closed = true; this.el.contentEditable = 'false'; }

  draw() {
    const list = this.as ? viewFor(this.blocks, this.as) : this.blocks;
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
      this.paint(ln, b, names[0]);
    });
    have.forEach((c) => c.remove());
  }

  private paint(ln: HTMLElement, b: Block, first: string | undefined) {
    if (this.drawn.get(ln) === b) return;
    this.drawn.set(ln, b);
    const box = document.createElement('div'), text = textOf(b.r), spans = subjectSpans(text, b.m);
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
    const s = this.as ? null : this.sel();
    if (!s || !this.blocks[s[0].i]) return this.h.sel(null);
    const r = this.same(s) ? this.hiddenAt(s) : s, l = r ? this.letters(r) : [];
    const hid = l.filter((x) => x.w), left = toChars(this.blocks[s[0].i].r)[s[0].o - 1];
    const chosen = this.same(s) ? (left ? [left] : []) : l;
    this.h.sel({
      text: r ? this.textIn(r).replace(/\s+/g, ' ').trim() : '', type: this.blocks[s[0].i].t,
      hidden: hid.length ? [...new Set(hid.flatMap((x) => x.w.split(',')))] : null, owner: hid[0]?.o ?? '',
      mayChange: l.some((x) => mayHide(x, this.me)),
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
    this.blocks = applyOps(this.blocks, ops, this.me, Date.now(), { trust: true }).blocks;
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
      const c = [...(n === 0 ? left : []), ...this.mk(txt, n === 0 && like?.w ? like : undefined, n === 0 ? like?.f : ''), ...(n === parts.length - 1 ? right : [])];
      return n === 0 ? { ...A, t, r: toRuns(c) } : { id: newId(), t, r: toRuns(c), at: Date.now() };
    });
    const last = out[out.length - 1];
    this.commit([...this.blocks.slice(0, a.i), ...out, ...this.blocks.slice(b.i + 1)], { i: a.i + out.length - 1, o: textOf(last.r).length - right.length });
  }
  insert(text: string) {
    const s = this.sel();
    if (!s || this.as || !text) return;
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
    if (this.as || !s) { e.preventDefault(); return; }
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
    let f = like?.f ?? '';
    for (const x of this.next) f = f.includes(x) ? f.replace(x, '') : f + x;
    this.next = '';
    let r = [...c.slice(0, a), ...this.mk(add, like, [...'bishc'].filter((x) => f.includes(x)).join('')), ...c.slice(c.length - z)];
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
    if (!s || this.as) return;
    if (this.same(s)) { this.next = this.next.includes(f) ? this.next.replace(f, '') : this.next + f; this.tell(); return; }
    const on = this.letters(s).every((x) => x.f.includes(f));
    this.commit(this.each(s, (x) => ({ ...x, f: [...'bishc'].filter((y) => (y === f ? !on : x.f.includes(y))).join('') })), s);
  }
  type(t: BlockType) {
    const s = this.sel();
    if (!s || this.as) return;
    const [a, b] = s, end = b.i > a.i && b.o === 0 ? b.i - 1 : b.i;
    const all = this.blocks.slice(a.i, end + 1).every((x) => x.t === t);
    this.commit(this.blocks.map((x, i) => (i >= a.i && i <= end ? { ...x, t: all ? 'p' as const : t, d: false } : x)), s);
  }
  private toggleDone(id: string) { this.commit(this.blocks.map((x) => (x.id === id ? { ...x, d: !x.d } : x)), null); }
  /** The chosen text is seen only by these people (and its writers); nobody named = by all. */
  hide(who: string[]): boolean {
    let s = this.sel();
    if (s && this.same(s)) s = this.hiddenAt(s);
    if (!s || this.as) return false;
    const w = [...who].sort().join(',');
    this.commit(this.each(s, (x) => (mayHide(x, this.me) ? { ...x, w, o: w ? this.me : '' } : x)), s);
    return true;
  }

  /** The newest text from the server, with what I typed since `sent` put on top; the cursor stays at its letter. */
  receive(list: Block[], sent: Block[]) {
    const mine = diffOps(sent, this.blocks), s = this.sel(), old = this.blocks, top = this.past[this.past.length - 1];
    if (top) top.typing = 0; // Undo of what I type next must not reach back over this
    this.blocks = mine.length ? applyOps(list, mine, this.me, Date.now(), { trust: true }).blocks : list;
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
