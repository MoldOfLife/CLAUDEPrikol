# HOS ETA

ETA для диспетчера с учётом HOS (Pacific time). Monorepo:

- `packages/engine` — чистый TS-движок (без DOM), тесты `npm test`
- `apps/web` — React PWA (Vite), `npm run dev`

## Запуск
```
npm install
npm test
npm run dev           # сайт на :5173 (и в локальной сети)
vercel --prod         # опубликовать в интернет
```
Опционально: `VITE_TOMTOM_KEY` — ключ TomTom для слоя пробок на карте.

## Часовые пояса
Las Vegas (Pacific), +1 (Mountain), +2 (Central), +3 (Eastern). Выбор запоминается.

## Сохранённые ETA
Хранятся в localStorage устройства (`apps/web/src/saved.ts`). Для Capacitor замените на Preferences.

## Что НЕ моделируется (по решению)
30-минутный брейк, split sleeper, adverse +2h, short-haul, выпадение дней из 70/8.

## Capacitor
`VITE_API_BASE=https://<your>.vercel.app npm run build`, затем `npx cap init && npx cap add ios android`. Движок импортируется как есть (в React Native тоже).

## Запуск на этом компьютере

Двойной щелчок по `start-local.command` (или `npm run serve`) → http://localhost:5173. Сайт виден только на этом компьютере.
Для других в Wi-Fi — осознанно: `npm run serve:lan`. Разработка: `npm run dev`. Проверки: `npm test`, `npm audit`.
Безопасность и спутниковая карта — см. `SECURITY_REPORT.md` (внутренний документ).

## Точность адресов

Каждый ответ геокодеров (US Census, OpenStreetMap/Nominatim, Photon) сверяется с введённым адресом: номер дома, улица, ZIP, город, штат.
Несовпадения показываются (⚠ другой ZIP и т. п.), такой ответ не считается точным и не выбирается по Enter.
Уровень точности: здание (контур из OSM), адресная точка, «по нумерации улицы» (±30 м), только улица, район.
После выбора ищется здание с этим номером в OpenStreetMap и въезд для трака с улицы адреса; маршрут OSRM ведёт к этому въезду, пунктир — последние метры до здания.
Если адрес есть в нескольких городах — сайт просит выбрать. Код: `apps/web/src/addressMatch.ts`, `apps/web/src/precise.ts`.
