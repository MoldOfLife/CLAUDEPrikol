/**
 * The posts of the feed "Что нового" on the start screen, newest first. A new one goes on top of the list:
 *   id    the day and the time of the release in Moldova, "2026-12-30.t181500": posts are also written on the site itself
 *         and stand among these by the time (the first ones only have a number of the day). It never changes afterwards:
 *         the edits made on the site belong to it;
 *   text  two or three short sentences in Russian: what the dispatcher can do now and where it is;
 *   pics  up to four pictures from ./img (webp, up to 1200 px wide), only with made-up drivers, loads and names.
 * What was edited, added or deleted on the site lies over this list (see feed.ts and /api/news) and wins.
 */
import eld from './img/eld.webp';
import entry from './img/entry.webp';
import iowa80 from './img/iowa80.webp';
import lights from './img/lights.webp';
import list from './img/list.webp';
import mail from './img/mail.webp';
import ratecon from './img/ratecon.webp';
import rings from './img/rings.webp';

/** `id`: the name of a picture of the code, or the id it got when it was uploaded on the site. */
export interface Pic { id: string; src: string; w: number; h: number; alt: string; /** whose map or data it is */ by?: string }
export interface Post { id: string; title: string; text: string; pics?: Pic[] }

export const POSTS: Post[] = [
  {
    id: '2026-12-31.t042834', title: 'Рабочая почта на сайте',
    text: 'На главном экране есть кнопка Mail. Сайт читает переписку по датам и пишет сверху, кто прислал последнее сообщение и что от вас просят. Если ответа ждут дольше 30 минут, кружок краснеет. Открытое здесь письмо становится прочитанным и в Gmail.',
    pics: [
      { id: 'rings', src: rings, w: 1000, h: 625, alt: 'Кружки ожидания: 3 и 12 минут жёлтые, 38 минут красный' },
      { id: 'mail', src: mail, w: 1200, h: 750, alt: 'Список писем с кружками ожидания, справа открыта переписка: сверху написано, что просят' },
    ],
  },
  {
    id: '2026-12-29.2', title: 'Адрес находится, пока вы его печатаете',
    text: 'У сайта теперь своя база: 7,3 миллиона адресов компаний и складов США. Раньше точку на карте ждали около 6 секунд, теперь обычно меньше секунды. Огни на картинке и есть эти адреса.',
    pics: [{ id: 'lights', src: lights, w: 1000, h: 625, alt: 'Карта США из огней: каждый огонёк это адреса из базы сайта', by: 'Данные: Overture Maps Foundation' }],
  },
  {
    id: '2026-12-29.1', title: 'Видно, где въезд для трака',
    text: 'Сайт обводит нужное здание и ведёт к нему линию от въезда с улицы. Спутник тоже стал чётче: на второй картинке трак-стоп Iowa 80, видно каждый трак. Въезд берётся из открытых карт, поэтому ворота сверяйте с водителем.',
    pics: [
      { id: 'entry', src: entry, w: 900, h: 900, alt: 'Склад на спутнике обведён белым, от улицы к нему идёт синяя линия', by: 'Снимки: USDA NAIP. Карта: © OpenStreetMap' },
      { id: 'iowa80', src: iowa80, w: 560, h: 560, alt: 'Трак-стоп Iowa 80 на спутнике: видно каждый трак' },
    ],
  },
  {
    id: '2026-12-28.5', title: 'Два водителя в траке',
    text: 'Во втором шаге переключите Solo на Team. Сайт посчитает рейс без остановок на 10 часов и без рестарта на 34. Останутся Pre-trip и короткие стопы, их длину можно поменять.',
  },
  {
    id: '2026-12-28.4', title: 'Исправили две ошибки',
    text: '«Следующий груз» теперь стирает часы прошлого водителя, а «Отменить» их возвращает. В сообщении брокеру город, где стоит трак, больше не попадает на место города доставки.',
  },
  {
    id: '2026-12-28.3', title: 'Yard и Boxwheel на карте',
    text: 'Приблизьте карту к Лас-Вегасу, и они появятся с подписями. Издалека их не видно, чтобы не мешали.',
  },
  {
    id: '2026-12-28.2', title: 'Часы со скриншота ELD',
    text: 'Нажмите Win+Shift+S, выделите часы водителя и вставьте их в калькулятор через Ctrl+V. Drive, Shift, Cycle и статус заполнятся сами. Картинку читает Google Gemini, сайт её не хранит.',
    pics: [{ id: 'eld', src: eld, w: 784, h: 860, alt: 'Скриншот ELD вставлен в калькулятор, под ним заполненные часы' }],
  },
  {
    id: '2026-12-28.1', title: 'Списки для следующей смены',
    text: 'Пишите в List, что осталось доделать: список общий, и вся смена видит его сразу. Тема письма копируется одним нажатием. Строку или целый список можно оставить только для выбранных людей. Через неделю список исчезает сам.',
    pics: [{ id: 'list', src: list, w: 1200, h: 560, alt: 'Общий список с задачами: тема письма выделена синим и скопирована' }],
  },
  {
    id: '2026-12-27.3', title: 'Кто сейчас на смене',
    text: 'Кнопка «Смена» в калькуляторе показывает, кто работает, до какого часа и кто будет следующим. Там же расписание на любой день недели, время молдавское.',
  },
  {
    id: '2026-12-27.2', title: 'Вопросы по грузу',
    text: 'Под расчётом ETA можно спросить Gemini: успевает ли трак, где будет отдых, платят ли detention. Ответ берётся только из расчёта и вашего rate con.',
  },
  {
    id: '2026-12-27.1', title: 'Рейс из rate confirmation',
    text: 'Загрузите PDF, DOCX или фото, и сайт сам найдёт погрузку, выгрузку, время и ставку. Проверьте поля и нажмите «Заполнить маршрут».',
    pics: [{ id: 'ratecon', src: ratecon, w: 1200, h: 502, alt: 'Окно Rate confirmation: слева документ, справа найденные поля' }],
  },
];

// ---- what was written on the site over the posts of the code ----
/** One edited post: title, text, pictures (a name from the code or an uploaded one). `gone`: deleted. */
export interface Saved { t: string; x: string; p?: SavedPic[]; gone?: 1 }
export type SavedPic = string | { id: string; w: number; h: number };
/** The same limits stand on the server (a test keeps them equal). `bytes`: of one uploaded picture. */
export const LIMITS = { title: 120, text: 2000, pics: 4, bytes: 450_000 };
const CODE_PICS = new Map(POSTS.flatMap((p) => p.pics ?? []).map((x) => [x.id, x]));

/** Pictures added in this very tab are shown from its memory: nothing is loaded back only to be seen. */
export const fresh = new Map<string, string>();
export const picFrom = (p: SavedPic, alt = ''): Pic | null => (typeof p === 'string' ? CODE_PICS.get(p) ?? null : { ...p, src: fresh.get(p.id) ?? `/api/news?pic=${p.id}`, alt });
export const toSaved = (p: Post): Saved => ({ t: p.title, x: p.text, ...(p.pics?.length ? { p: p.pics.map((x) => (CODE_PICS.has(x.id) ? x.id : { id: x.id, w: x.w, h: x.h })) } : {}) });

/** The feed as everybody sees it, newest first. */
export function merge(saved: Record<string, Saved>, code = POSTS): Post[] {
  const out = code.filter((p) => !saved[p.id]);
  for (const [id, s] of Object.entries(saved)) {
    if (s.gone) continue;
    const pics = (s.p ?? []).flatMap((x) => picFrom(x, s.t) ?? []);
    out.push({ id, title: s.t, text: s.x, ...(pics.length ? { pics } : {}) });
  }
  return out.sort((a, b) => (a.id < b.id ? 1 : -1));
}

// ---- addresses: #news is the feed, #news/lights one picture of it over the whole screen ----
export const NEWS = '#news';
export const picOf = (hash: string, posts: Post[]): Pic | null => {
  const id = /^#news\/([\w-]+)$/.exec(hash)?.[1];
  return (id && posts.flatMap((p) => p.pics ?? []).find((x) => x.id === id)) || null;
};
export const levelOf = (hash: string, posts: Post[]) => (picOf(hash, posts) ? 2 : hash === NEWS || hash.startsWith(`${NEWS}/`) ? 1 : 0); // an unknown picture opens the feed

/** A number stays with its word and a short word with the next one: "6 секунд", "с водителем" are never torn at the end of a line. */
export const tidy = (s: string) => s.replace(/(?<=^|[\s«(])(\d[\d,]*|[а-яё]{1,2}) /gi, '$1\u00a0');

export const dayOf = (p: Post) => p.id.slice(0, 10);

/** "сегодня", "вчера", then the date; the year only when it is not this one. */
export function dayText(day: string, now = new Date()): string {
  const [y, m, d] = day.split('-').map(Number), then = new Date(y, m - 1, d);
  const ago = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - then.getTime()) / 86_400_000);
  if (ago <= 0) return 'сегодня';
  if (ago === 1) return 'вчера';
  return new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', ...(y === now.getFullYear() ? {} : { year: 'numeric' }) }).format(then);
}

// ---- what is read already: the id of the newest post seen, in this browser only ----
const SEEN = 'news.seen';
export const loadSeen = () => { try { return localStorage.getItem(SEEN) ?? ''; } catch { return ''; } };
export const saveSeen = (id: string) => { try { localStorage.setItem(SEEN, id); } catch { /* private mode: the posts stay marked as new */ } };
export const unread = (seen: string, posts: Post[]) => posts.filter((p) => p.id > seen).length;
