import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { takeAuthResult } from './account';
import photo from './home.jpg';
import { Icon } from './icons';
import { reduceMotion } from './motion';
import { News } from './news/News';
import './home.css';

// The team's own words, in Russian in every language. The ETA counts rush hours but not the weather: that is only a warning.
const TITLE = 'Эта хуйня сделана для афтер аурсов, чтобы автоматизировать наши базовые задачи по подсчёту ETA';
const ABOUT = 'Алгоритм калькулятора работает точно: он учитывает правила HOS, пробки в час пик и часовые пояса, а об опасной погоде на маршруте предупреждает.';

/** The start: what this is, three big buttons, the photo and the updates in the corner. The names of the buttons are the same in every language. */
export function Home({ soon }: { soon: () => void }) {
  const [ready, setReady] = useState(false); // the halves of the photo move only when there is something to see
  const duo = useRef<HTMLDivElement>(null);
  useEffect(() => {
    takeAuthResult(); // "?auth=ok" after signing in: nothing to say here, only cleaned from the address
    const id = window.setTimeout(soon, 600); // the pages open at once later
    return () => window.clearTimeout(id);
  }, [soon]);
  const tilt = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || reduceMotion()) return;
    duo.current?.style.setProperty('--ry', `${((e.clientX / window.innerWidth - 0.5) * 9).toFixed(2)}deg`);
    duo.current?.style.setProperty('--rx', `${((0.5 - e.clientY / window.innerHeight) * 7).toFixed(2)}deg`);
  };
  return (
    <main className="home" onPointerMove={tilt}>
      <div className="homeIn">
        <header className="homeTop" lang="ru">
          <h1>{TITLE.split(' ').map((w, i) => <span key={i}><span style={{ '--i': i } as CSSProperties}>{w}</span>{' '}</span>)}</h1>
          <p>{ABOUT}</p>
        </header>
        <nav className="homeNav" aria-label="HOS ETA">
          <a className="homeBtn red" href="#calc"><span>Calculator</span><Icon name="chevron" /></a>
          <a className="homeBtn" href="#list"><span>List</span><Icon name="chevron" /></a>
          <a className="homeBtn" href="#mail"><span>Mail</span><Icon name="chevron" /></a>
        </nav>
        <News />
        <div ref={duo} className={ready ? 'duo on' : 'duo'}>
          <img className="l" src={photo} alt="Фото: половины двух лиц, сложенные в одно" width={323} height={530} onLoad={() => setReady(true)} draggable={false} />
          <img className="r" src={photo} alt="" width={323} height={530} draggable={false} />
        </div>
      </div>
    </main>
  );
}
