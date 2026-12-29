import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { Icon } from '../icons';
import { useEscape } from '../keys';
import { change, keepDraft, NewsError, nowFeed, type Code, type Draft } from './feed';
import { fresh, LIMITS, picFrom, type SavedPic } from './posts';
import { shrink } from './shrink';

const WORDS: Record<Code, string> = {
  net: 'Нет связи. Текст не потерян, нажмите ещё раз',
  signin: 'Вход устарел. Обновите страницу и войдите снова, текст останется здесь',
  reader: 'У этой почты нет прав на правку',
  rate: 'Слишком часто. Подождите минуту',
  full: 'В ленте уже 200 постов. Удалите старые',
  size: 'Картинка слишком тяжёлая',
  pic: 'Этот файл не открывается как картинка',
};
const code = (e: unknown): Code => (e instanceof NewsError ? e.code : 'net');

/** What the feed gives to the form: how to close it, how to open it again and how to say something at the bottom. */
export interface Desk { close: () => void; reopen: (d: Draft) => void; say: (text: string, undo?: () => Promise<unknown> | void) => void }

/** A post being written, in its own place in the feed. `id` is "new" for a new one. */
export default function Edit({ id, was, start, desk }: { id: string; was: Draft; start: Draft; desk: Desk }) {
  const isNew = id === 'new';
  const [d, setD] = useState(start);
  const [ups, setUps] = useState<{ key: string; src: string }[]>([]); // pictures on their way to the server
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState('');
  const title = useRef<HTMLTextAreaElement>(null), text = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null);
  const live = useRef(true), last = useRef(d), sent = useRef(0);
  last.current = d;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const put = (f: (d: Draft) => Draft) => { const next = f(last.current); last.current = next; setD(next); keepDraft(id, next); };
  const pics = d.p ?? [], room = LIMITS.pics - pics.length - ups.length;
  const changed = JSON.stringify(d) !== JSON.stringify(was);

  // the fields are as high as their text; while one is measured the feed is shorter for a moment and must not jump
  const grow = (el: HTMLTextAreaElement | null) => {
    const list = el?.closest('.nwList');
    if (!el || !list) return;
    const at = list.scrollTop;
    el.style.height = '0'; el.style.height = `${el.scrollHeight}px`;
    list.scrollTop = at;
  };
  useLayoutEffect(() => { grow(title.current); grow(text.current); }, [d.t, d.x]);
  useEffect(() => {
    const again = () => { grow(title.current); grow(text.current); }, el = isNew ? title.current : text.current;
    el?.focus(); el?.setSelectionRange(el.value.length, el.value.length);
    window.addEventListener('resize', again);
    return () => window.removeEventListener('resize', again);
  }, [isNew]);

  const add = (files: Iterable<File>) => {
    const all = [...files].filter((f) => f.type.startsWith('image/'));
    if (!all.length) return false;
    setErr(all.length > room ? `В посте помещается ${LIMITS.pics} картинки` : '');
    for (const f of all.slice(0, Math.max(0, room))) void send(f);
    return true;
  };
  const send = async (f: File) => {
    const key = String(++sent.current), src = URL.createObjectURL(f);
    setUps((u) => [...u, { key, src }]);
    try {
      const { blob, data, w, h } = await shrink(f), { id: got } = await change({ a: 'pic', d: data });
      if (!got) throw new NewsError('net');
      fresh.set(got, URL.createObjectURL(blob));
      if (live.current) put((x) => ({ ...x, p: [...(x.p ?? []), { id: got, w, h }] }));
    } catch (e) { setErr(code(e) === 'net' ? 'Картинка не загрузилась: нет связи' : WORDS[code(e)]); } finally {
      setUps((u) => u.filter((x) => x.key !== key)); URL.revokeObjectURL(src);
    }
  };
  const drop = (n: number) => put(({ p, ...x }) => { const left = (p ?? []).filter((_, i) => i !== n); return left.length ? { ...x, p: left } : x; });

  const rest = LIMITS.text - d.x.length;
  const tight = d.t.length >= LIMITS.title ? `Заголовок не длиннее ${LIMITS.title} знаков` : rest < 200 ? (rest > 0 ? `Осталось знаков: ${rest}` : `Текст не длиннее ${LIMITS.text} знаков`) : '';
  const ready = !!d.t.trim() && !ups.length && !busy;
  const save = async () => {
    if (!ready) return;
    if (!isNew && !changed) { desk.close(); return; }
    setBusy(true); setErr('');
    const { n, ...post } = d;
    try {
      await change({ a: 'save', id: n ? `new.${n}` : id, post });
      desk.close(); desk.say(isNew ? 'Опубликовано, видно всем' : 'Сохранено, видно всем');
    } catch (e) { setErr(code(e) === 'pic' ? 'Одной из картинок уже нет на сайте. Уберите её и добавьте снова' : WORDS[code(e)]); setBusy(false); }
  };
  const cancel = () => {
    if (busy) return;
    desk.close();
    if (changed) desk.say(isNew ? 'Пост не опубликован' : 'Правка отменена', () => desk.reopen(last.current));
  };
  const remove = async () => {
    setBusy(true); setErr('');
    const before = nowFeed().saved[id];
    try {
      await change({ a: 'del', id });
      desk.close(); desk.say('Пост удалён', () => change(before ? { a: 'save', id, post: before } : { a: 'reset', id }));
    } catch (e) { setErr(WORDS[code(e)]); setBusy(false); }
  };
  useEscape(cancel);

  const type = (k: 't' | 'x') => (e: ChangeEvent<HTMLTextAreaElement>) => put((x) => ({ ...x, [k]: e.target.value }));
  const keys = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); void save(); } else if (e.target === title.current) { e.preventDefault(); text.current?.focus(); }
  };
  const paste = (e: ClipboardEvent) => { if (!e.clipboardData.getData('text/plain') && add(e.clipboardData.files)) e.preventDefault(); };
  const files = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  return (
    <form className={over ? 'nwForm over' : 'nwForm'} aria-label={isNew ? 'Новый пост' : 'Правка поста'} onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={keys} onPaste={paste}
      onDragOver={(e) => { if (files(e)) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => { setOver(false); if (files(e)) { e.preventDefault(); add(e.dataTransfer.files); } }}>
      <div className="nwBox">
        <textarea ref={title} className="nwT" rows={1} maxLength={LIMITS.title} value={d.t} onChange={type('t')} placeholder="Заголовок" aria-label="Заголовок" enterKeyHint="next" />
        <textarea ref={text} className="nwX" rows={2} maxLength={LIMITS.text} value={d.x} onChange={type('x')} placeholder="Что нового и где это найти" aria-label="Текст поста" />
        {pics.length + ups.length > 0 && <div className="nwShots">
          {pics.map((p, i) => <Shot key={typeof p === 'string' ? p : p.id} pic={p} n={i + 1} drop={() => drop(i)} />)}
          {ups.map((u) => <span className="nwShot up" key={u.key}><img src={u.src} alt="" /><span className="nwSpin" role="status" aria-label="Картинка загружается" /></span>)}
        </div>}
      </div>
      {tight && <p className="nwLeft">{tight}</p>}
      <div className="nwActs">
        <button type="submit" className="primary" disabled={!ready} title="Ctrl/⌘ + Enter">{isNew ? 'Опубликовать' : 'Сохранить'}</button>
        <button type="button" className="textBtn quiet" onClick={cancel} disabled={busy}>Отмена</button>
        <button type="button" className="iconBtn" onClick={() => file.current?.click()} disabled={busy || room < 1} aria-label="Добавить картинку" title="Добавить картинку: файл, Ctrl+V или перетащить сюда"><Icon name="picture" /></button>
        {!isNew && <button type="button" className="iconBtn nwDel" onClick={() => void remove()} disabled={busy} aria-label="Удалить пост" title="Удалить пост"><Icon name="trash" /></button>}
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { add(e.target.files ?? []); e.target.value = ''; }} />
      </div>
      {err && <p className="nwErr" role="alert">{err}</p>}
    </form>
  );
}

function Shot({ pic, n, drop }: { pic: SavedPic; n: number; drop: () => void }) {
  const p = picFrom(pic);
  return <span className="nwShot">{p && <img src={p.src} alt={p.alt || `Картинка ${n}`} />}<button type="button" onClick={drop} aria-label={`Убрать картинку ${n}`} title="Убрать картинку"><Icon name="close" /></button></span>;
}
