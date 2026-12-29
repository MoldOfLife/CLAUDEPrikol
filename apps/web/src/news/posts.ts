/**
 * The posts of the feed "Что нового" on the start screen, newest first. A new one goes on top of the list:
 *   id    the day and a number in that day, always larger than the id below it: "2026-12-29.3";
 *   text  two or three short sentences in Russian: what the dispatcher can do now and where it is;
 *   pics  none, one or two pictures from ./img (webp, up to 1200 px wide), only with made-up drivers, loads and names.
 */
import eld from './img/eld.webp';
import entry from './img/entry.webp';
import iowa80 from './img/iowa80.webp';
import lights from './img/lights.webp';
import list from './img/list.webp';
import ratecon from './img/ratecon.webp';

export interface Pic { src: string; w: number; h: number; alt: string; /** whose map or data it is */ by?: string }
export interface Post { id: string; title: string; text: string; pics?: Pic[] }

export const POSTS: Post[] = [
  {
    id: '2026-12-29.2', title: 'Адрес находится, пока вы его печатаете',
    text: 'У сайта теперь своя база: 7,3 миллиона адресов компаний и складов США. Раньше точку на карте ждали около 6 секунд, теперь обычно меньше секунды. Огни на картинке и есть эти адреса.',
    pics: [{ src: lights, w: 1000, h: 625, alt: 'Карта США из огней: каждый огонёк это адреса из базы сайта', by: 'Данные: Overture Maps Foundation' }],
  },
  {
    id: '2026-12-29.1', title: 'Видно, где въезд для трака',
    text: 'Сайт обводит нужное здание и ведёт к нему линию от въезда с улицы. Спутник тоже стал чётче: на второй картинке трак-стоп Iowa 80, видно каждый трак. Въезд берётся из открытых карт, поэтому ворота сверяйте с водителем.',
    pics: [
      { src: entry, w: 900, h: 900, alt: 'Склад на спутнике обведён белым, от улицы к нему идёт синяя линия', by: 'Снимки: USDA NAIP. Карта: © OpenStreetMap' },
      { src: iowa80, w: 560, h: 560, alt: 'Трак-стоп Iowa 80 на спутнике: видно каждый трак' },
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
    pics: [{ src: eld, w: 784, h: 860, alt: 'Скриншот ELD вставлен в калькулятор, под ним заполненные часы' }],
  },
  {
    id: '2026-12-28.1', title: 'Списки для следующей смены',
    text: 'Пишите в List, что осталось доделать: список общий, и вся смена видит его сразу. Тема письма копируется одним нажатием. Строку или целый список можно оставить только для выбранных людей. Через неделю список исчезает сам.',
    pics: [{ src: list, w: 1200, h: 560, alt: 'Общий список с задачами: тема письма выделена синим и скопирована' }],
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
    pics: [{ src: ratecon, w: 1200, h: 502, alt: 'Окно Rate confirmation: слева документ, справа найденные поля' }],
  },
];

// ---- addresses: #news is the feed, #news/2 one picture of it over the whole screen ----
export const NEWS = '#news';
export const PICS = POSTS.flatMap((p) => p.pics ?? []);
export const picOf = (hash: string): Pic | null => PICS[Number(/^#news\/(\d+)$/.exec(hash)?.[1] ?? -1)] ?? null;
export const levelOf = (hash: string) => (picOf(hash) ? 2 : hash === NEWS || hash.startsWith(`${NEWS}/`) ? 1 : 0); // an unknown picture opens the feed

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
export const latest = () => POSTS[0]?.id ?? '';
export const loadSeen = () => { try { return localStorage.getItem(SEEN) ?? ''; } catch { return ''; } };
export const saveSeen = (id: string) => { try { localStorage.setItem(SEEN, id); } catch { /* private mode: the posts stay marked as new */ } };
export const unread = (seen: string, posts = POSTS) => posts.filter((p) => p.id > seen).length;
