import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { takeAuthResult } from './account';
import { Icon } from './icons';
import { usePage } from './page';

const loadCalc = () => import('./App');
const loadLists = () => import('./lists/Lists');
const Calc = lazy(() => loadCalc().then((m) => ({ default: m.App })));
const Lists = lazy(() => loadLists().then((m) => ({ default: m.Lists })));

/** The menu: two big buttons. The names are the team's, the same in every language. */
function Home() {
  useEffect(() => {
    takeAuthResult(); // "?auth=ok" after signing in: nothing to say here, only cleaned from the address
    const id = window.setTimeout(() => { void loadCalc(); void loadLists(); }, 600); // the pages open at once later
    return () => window.clearTimeout(id);
  }, []);
  return (
    <main className="home">
      <h1 className="visually-hidden">HOS ETA</h1>
      <nav className="homeNav" aria-label="HOS ETA">
        <a className="homeBtn red" href="#calc"><span>Calculator</span><Icon name="chevron" /></a>
        <a className="homeBtn" href="#list"><span>List</span><Icon name="chevron" /></a>
      </nav>
    </main>
  );
}

export function Root() {
  const page = usePage();
  // once opened, the calculator is only hidden behind the other pages: the hours and the answer stay as they were
  const [opened, setOpened] = useState(page === 'calc');
  if (page === 'calc' && !opened) setOpened(true);
  const calc = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (calc.current) calc.current.inert = page !== 'calc';
    // a shared route link leaves an empty address: a reload must come back to the calculator, not to the menu
    if (page === 'calc' && !window.location.hash) window.history.replaceState(window.history.state, '', '#calc');
  });
  return (
    <>
      {opened && <div ref={calc} className={page === 'calc' ? 'pg' : 'pg off'}><Suspense fallback={null}><Calc /></Suspense></div>}
      {page === 'home' && <Home />}
      {page === 'list' && <Suspense fallback={null}><Lists /></Suspense>}
    </>
  );
}
