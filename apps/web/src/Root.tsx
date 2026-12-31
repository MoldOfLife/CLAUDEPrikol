import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Home } from './Home';
import { usePage } from './page';

const loadCalc = () => import('./App');
const loadLists = () => import('./lists/Lists');
const loadMail = () => import('./mail/Mail');
const loadAll = () => { void loadCalc(); void loadLists(); void loadMail(); };
const Calc = lazy(() => loadCalc().then((m) => ({ default: m.App })));
const Lists = lazy(() => loadLists().then((m) => ({ default: m.Lists })));
const Mail = lazy(() => loadMail().then((m) => ({ default: m.Mail })));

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
      {page === 'home' && <Home soon={loadAll} />}
      {page === 'list' && <Suspense fallback={null}><Lists /></Suspense>}
      {page === 'mail' && <Suspense fallback={null}><Mail /></Suspense>}
    </>
  );
}
