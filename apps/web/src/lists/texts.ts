import type { Lang } from '../i18n';

const en = {
  title: 'Lists', fresh: 'New list', empty: 'No lists this week yet', untitled: 'Empty list', menu: 'Main menu', calc: 'Calculator',
  hint: 'What is left for the next shift', tasks: (l: number, n: number) => (l ? `${l} of ${n} left` : 'all done'),
  zone: { md: 'Moldova', lv: 'Las Vegas' }, zoneTip: 'Click: the other time', pick: 'Choose a list or start a new one',
  tools: 'Text style', h1: 'Heading', h2: 'Small heading', b: 'Bold', i: 'Italic', s: 'Strike through', h: 'Marker', c: 'Red text', li: 'List', ck: 'Tasks', qt: 'Quote', undo: 'Undo', redo: 'Redo',
  whoList: 'Who the list is for', everyone: 'Everyone', some: 'Chosen people', send: 'Send to them', listAll: 'Everyone sees this list', listFor: (n: string) => `This list is for: ${n}`, listPick: 'Choose who gets this list. Until then everyone sees it', listBy: (n: string) => `Only ${n} can change this`,
  from: 'From', to: 'To',
  who: 'Who the text is for', select: 'Select some text to leave it only for certain people', chosen: (t: string) => `Selected: “${t}”`, sees: (n: string) => `Left for: ${n}`,
  notMine: (n: string) => `Hidden by ${n}: only they can change it`, only: 'Leave it for them', all: 'Open to everyone', needNames: 'Choose at least one name',
  adm: 'The site admin can also see text left for someone and lists for chosen people.', self: (n: string) => `${n} (me)`, me: 'You',
  subj: 'E-mail subject: select the text and click. In a marked one: click to unmark', grip: 'Pull to correct the subject',
  pin: 'Pin on top for everyone', unpin: 'Unpin', del: 'Delete the list', delAsk: (n: string) => `Delete “${n}” for everyone? This cannot be undone`, yes: 'Delete', no: 'Cancel',
  copied: 'Copied', copyTip: 'Click to copy',
  status: { loading: 'Opening…', saving: 'Saving…', saved: 'Saved', signin: 'Sign in again', 'auth-off': 'Sign-in is not set up', 'store-off': 'The database for lists is not connected yet', gone: 'This list is deleted or no longer open to you', size: 'The list is too long', rate: 'Too many requests, trying again', net: 'No connection, trying again' },
};
type T = typeof en;
const ru: T = {
  title: 'Списки', fresh: 'Новый список', empty: 'На этой неделе списков ещё нет', untitled: 'Пустой список', menu: 'Главное меню', calc: 'Калькулятор',
  hint: 'Что осталось на следующую смену', tasks: (l, n) => (l ? `осталось ${l} из ${n}` : 'всё сделано'),
  zone: { md: 'Молдова', lv: 'Лас-Вегас' }, zoneTip: 'Нажмите: другое время', pick: 'Выберите список или начните новый',
  tools: 'Оформление текста', h1: 'Заголовок', h2: 'Подзаголовок', b: 'Жирный', i: 'Курсив', s: 'Зачеркнуть', h: 'Маркер', c: 'Красный текст', li: 'Список', ck: 'Задачи', qt: 'Цитата', undo: 'Отменить', redo: 'Вернуть',
  whoList: 'Для кого список', everyone: 'Всем', some: 'Выбранным', send: 'Отправить им', listAll: 'Этот список видят все', listFor: (n) => `Список для: ${n}`, listPick: 'Выберите, кому отправить список. Пока его видят все', listBy: (n) => `Изменить может только ${n}`,
  from: 'От кого', to: 'Кому',
  who: 'Для кого текст', select: 'Выделите текст, чтобы оставить его только для определённых людей', chosen: (t) => `Выделено: «${t}»`, sees: (n) => `Оставлено для: ${n}`,
  notMine: (n) => `Скрыто автором (${n}), доступ меняет только автор`, only: 'Оставить только им', all: 'Открыть всем', needNames: 'Выберите хотя бы одно имя',
  adm: 'Текст, оставленный кому-то, и списки для выбранных видит ещё администратор сайта.', self: (n) => `${n} (я)`, me: 'Вы',
  subj: 'Название письма: выделите текст и нажмите. Если уже отмечено, нажатие снимет отметку', grip: 'Потяните, чтобы поправить название письма',
  pin: 'Закрепить сверху для всех', unpin: 'Открепить', del: 'Удалить список', delAsk: (n) => `Удалить «${n}» у всех? Вернуть будет нельзя`, yes: 'Удалить', no: 'Отмена',
  copied: 'Скопировано', copyTip: 'Нажмите, чтобы скопировать',
  status: { loading: 'Открываю…', saving: 'Сохраняю…', saved: 'Сохранено', signin: 'Войдите заново', 'auth-off': 'Вход не настроен', 'store-off': 'База для списков ещё не подключена', gone: 'Список удалён или больше не открыт для вас', size: 'Список слишком длинный', rate: 'Слишком много запросов, пробую ещё раз', net: 'Нет связи, пробую ещё раз' },
};
const ro: T = {
  title: 'Liste', fresh: 'Listă nouă', empty: 'Nu sunt liste săptămâna asta', untitled: 'Listă goală', menu: 'Meniul principal', calc: 'Calculator',
  hint: 'Ce rămâne pentru tura următoare', tasks: (l, n) => (l ? `au rămas ${l} din ${n}` : 'totul e gata'),
  zone: { md: 'Moldova', lv: 'Las Vegas' }, zoneTip: 'Apasă: cealaltă oră', pick: 'Alege o listă sau începe una nouă',
  tools: 'Stilul textului', h1: 'Titlu', h2: 'Subtitlu', b: 'Aldin', i: 'Cursiv', s: 'Tăiat', h: 'Marker', c: 'Text roșu', li: 'Listă', ck: 'Sarcini', qt: 'Citat', undo: 'Anulează', redo: 'Refă',
  whoList: 'Pentru cine e lista', everyone: 'Toți', some: 'Cei aleși', send: 'Trimite-le', listAll: 'Lista o văd toți', listFor: (n) => `Lista e pentru: ${n}`, listPick: 'Alege cui trimiți lista. Până atunci o văd toți', listBy: (n) => `Doar ${n} poate schimba asta`,
  from: 'De la', to: 'Pentru',
  who: 'Pentru cine e textul', select: 'Selectează text ca să-l lași doar pentru anumiți oameni', chosen: (t) => `Selectat: „${t}”`, sees: (n) => `Lăsat pentru: ${n}`,
  notMine: (n) => `Ascuns de autor (${n}), doar autorul schimbă accesul`, only: 'Lasă-l doar lor', all: 'Deschide tuturor', needNames: 'Alege cel puțin un nume',
  adm: 'Textul lăsat cuiva și listele pentru cei aleși le vede și administratorul site-ului.', self: (n) => `${n} (eu)`, me: 'Tu',
  subj: 'Subiectul e-mailului: selectează textul și apasă. Dacă e deja marcat, apăsarea scoate marcajul', grip: 'Trage ca să corectezi subiectul',
  pin: 'Fixează sus pentru toți', unpin: 'Anulează fixarea', del: 'Șterge lista', delAsk: (n) => `Ștergi „${n}” pentru toți? Nu se poate anula`, yes: 'Șterge', no: 'Renunță',
  copied: 'Copiat', copyTip: 'Apasă ca să copiezi',
  status: { loading: 'Se deschide…', saving: 'Se salvează…', saved: 'Salvat', signin: 'Conectează-te din nou', 'auth-off': 'Conectarea nu e setată', 'store-off': 'Baza de date pentru liste nu e conectată încă', gone: 'Lista e ștearsă sau nu mai e deschisă pentru tine', size: 'Lista e prea lungă', rate: 'Prea multe cereri, încerc din nou', net: 'Fără conexiune, încerc din nou' },
};
export const TEXTS: Record<Lang, T> = { en, ru, ro };
