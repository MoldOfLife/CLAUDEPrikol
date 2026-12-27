import type { Lang } from '../i18n';

const en = {
  title: 'Lists', fresh: 'New list', empty: 'No lists this week yet', untitled: 'Empty list', menu: 'Main menu', calc: 'Calculator',
  hint: 'What is left for the next shift', tasks: (l: number, n: number) => (l ? `${l} of ${n} left` : 'all done'),
  zone: { md: 'Moldova', lv: 'Las Vegas' }, zoneTip: 'Click: the other time', pick: 'Choose a list or start a new one',
  tools: 'Text style', h1: 'Heading', h2: 'Small heading', b: 'Bold', i: 'Italic', s: 'Strike through', h: 'Marker', c: 'Red text', li: 'List', ck: 'Tasks', qt: 'Quote', undo: 'Undo', redo: 'Redo',
  who: 'Who can see it', select: 'Select some text to hide it from the others', chosen: (t: string) => `Selected: “${t}”`, sees: (n: string) => `Seen by ${n}`,
  notMine: (n: string) => `Hidden by ${n}: only they can change it`, only: 'Only they can see it', all: 'Everyone can see it', needNames: 'Choose at least one name', needText: 'Select some text first',
  eyes: 'Look as', self: (n: string) => `${n} (me)`, looking: (n: string) => `This is what ${n} sees`, back: 'Back to editing', me: 'You',
  copied: 'Copied', copyTip: 'Click to copy',
  status: { loading: 'Opening…', saving: 'Saving…', saved: 'Saved', signin: 'Sign in again', 'auth-off': 'Sign-in is not set up', 'store-off': 'The database for lists is not connected yet', gone: 'This list no longer exists', size: 'The list is too long', rate: 'Too many requests, trying again', net: 'No connection, trying again' },
};
type T = typeof en;
const ru: T = {
  title: 'Списки', fresh: 'Новый список', empty: 'На этой неделе списков ещё нет', untitled: 'Пустой список', menu: 'Главное меню', calc: 'Калькулятор',
  hint: 'Что осталось на следующую смену', tasks: (l, n) => (l ? `осталось ${l} из ${n}` : 'всё сделано'),
  zone: { md: 'Молдова', lv: 'Лас-Вегас' }, zoneTip: 'Нажмите: другое время', pick: 'Выберите список или начните новый',
  tools: 'Оформление текста', h1: 'Заголовок', h2: 'Подзаголовок', b: 'Жирный', i: 'Курсив', s: 'Зачеркнуть', h: 'Маркер', c: 'Красный текст', li: 'Список', ck: 'Задачи', qt: 'Цитата', undo: 'Отменить', redo: 'Вернуть',
  who: 'Кто это видит', select: 'Выделите текст, чтобы скрыть его от остальных', chosen: (t) => `Выделено: «${t}»`, sees: (n) => `Видят: ${n}`,
  notMine: (n) => `Скрыто автором (${n}), доступ меняет только автор`, only: 'Видят только они', all: 'Видят все', needNames: 'Выберите хотя бы одно имя', needText: 'Сначала выделите текст',
  eyes: 'Посмотреть глазами', self: (n) => `${n} (я)`, looking: (n) => `Так список видит ${n}`, back: 'Вернуться к правке', me: 'Вы',
  copied: 'Скопировано', copyTip: 'Нажмите, чтобы скопировать',
  status: { loading: 'Открываю…', saving: 'Сохраняю…', saved: 'Сохранено', signin: 'Войдите заново', 'auth-off': 'Вход не настроен', 'store-off': 'База для списков ещё не подключена', gone: 'Этого списка больше нет', size: 'Список слишком длинный', rate: 'Слишком много запросов, пробую ещё раз', net: 'Нет связи, пробую ещё раз' },
};
const ro: T = {
  title: 'Liste', fresh: 'Listă nouă', empty: 'Nu sunt liste săptămâna asta', untitled: 'Listă goală', menu: 'Meniul principal', calc: 'Calculator',
  hint: 'Ce rămâne pentru tura următoare', tasks: (l, n) => (l ? `au rămas ${l} din ${n}` : 'totul e gata'),
  zone: { md: 'Moldova', lv: 'Las Vegas' }, zoneTip: 'Apasă: cealaltă oră', pick: 'Alege o listă sau începe una nouă',
  tools: 'Stilul textului', h1: 'Titlu', h2: 'Subtitlu', b: 'Aldin', i: 'Cursiv', s: 'Tăiat', h: 'Marker', c: 'Text roșu', li: 'Listă', ck: 'Sarcini', qt: 'Citat', undo: 'Anulează', redo: 'Refă',
  who: 'Cine vede', select: 'Selectează text ca să-l ascunzi de ceilalți', chosen: (t) => `Selectat: „${t}”`, sees: (n) => `Văd: ${n}`,
  notMine: (n) => `Ascuns de autor (${n}), doar autorul schimbă accesul`, only: 'Văd doar ei', all: 'Văd toți', needNames: 'Alege cel puțin un nume', needText: 'Mai întâi selectează text',
  eyes: 'Privește ca', self: (n) => `${n} (eu)`, looking: (n) => `Așa vede lista ${n}`, back: 'Înapoi la editare', me: 'Tu',
  copied: 'Copiat', copyTip: 'Apasă ca să copiezi',
  status: { loading: 'Se deschide…', saving: 'Se salvează…', saved: 'Salvat', signin: 'Conectează-te din nou', 'auth-off': 'Conectarea nu e setată', 'store-off': 'Baza de date pentru liste nu e conectată încă', gone: 'Lista nu mai există', size: 'Lista e prea lungă', rate: 'Prea multe cereri, încerc din nou', net: 'Fără conexiune, încerc din nou' },
};
export const TEXTS: Record<Lang, T> = { en, ru, ro };
