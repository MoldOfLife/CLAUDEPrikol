/**
 * Background work of a trip, run once from the app shell (not from the lazy map):
 * the route, truck stops along it, weather at the hour the truck passes.
 * Each job is cancelled when its input changes, so an old answer never overwrites a new one.
 */
import { useEffect } from 'react';
import { trip, useTrip } from './trip';
import { fetchRoutes, RouteError } from './routing';
import { alongRoute, indexRoute, mergeDupes, timeAtMile } from './alongRoute';
import { loadFileStops, loadOsmStops } from './stopsData';
import { fetchAlerts, fetchRouteWeather } from './weather';
import { cumulative, pointAtMiles, TRUCK_MPH, type Place } from './geo';

export function useTripEffects() {
  const start = useTrip((s) => s.start);
  const stops = useTrip((s) => s.stops);
  const truck = useTrip((s) => s.truck);
  const retry = useTrip((s) => s.retry);
  const routes = useTrip((s) => s.routes);
  const sel = useTrip((s) => s.sel);
  const plan = useTrip((s) => s.plan);

  // ---- route through all placed points ----
  const placed = stops.filter((s) => s.place).map((s) => s.place!) as Place[];
  const routeKey = JSON.stringify([start, ...placed].map((p) => p && [p.lat, p.lon, p.access?.lat, p.access?.lon]));
  useEffect(() => {
    if (!start || !placed.length) { trip.set({ routes: [], sel: 0, routeState: 'idle', routeErr: null, source: null }); return; }
    const ac = new AbortController();
    trip.set({ routeState: 'loading', routeErr: null });
    fetchRoutes([start, ...placed], truck, ac.signal)
      .then((r) => { if (!ac.signal.aborted) trip.set({ routes: r.routes, sel: 0, routeState: 'ok', source: r.source }); })
      .catch((e) => {
        if (ac.signal.aborted) return;
        trip.set({ routes: [], routeState: 'fail', routeErr: e instanceof RouteError ? e.kind : 'failed' });
      });
    return () => ac.abort();
  }, [routeKey, truck, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- truck stops along the chosen route: the file at once, OpenStreetMap when it answers ----
  const route = routes[sel] ?? null;
  useEffect(() => {
    if (!route) { trip.set({ along: { state: 'idle', list: [], osm: 'idle' }, hi: null }); return; }
    const ac = new AbortController();
    trip.set({ along: { state: 'loading', list: [], osm: 'loading' }, hi: null });
    const ix = indexRoute(route.coords, route.miles);
    let file: Awaited<ReturnType<typeof loadFileStops>> = [];
    const put = (osm: Awaited<ReturnType<typeof loadOsmStops>>, osmState: 'loading' | 'ok' | 'fail') => {
      if (ac.signal.aborted) return;
      const list = alongRoute(mergeDupes([...osm, ...file]), ix);
      trip.set({ along: { state: 'ok', list, osm: osmState } });
    };
    void loadFileStops().then((f) => { file = f; put([], 'loading'); })
      .then(() => loadOsmStops(route.coords, ac.signal))
      .then((osm) => put(osm, 'ok'))
      .catch(() => { if (!ac.signal.aborted) put([], 'fail'); });
    return () => ac.abort();
  }, [route]);

  // ---- weather along the route, at the hour the truck gets there ----
  const etaKey = plan ? Math.round(plan.etaMs / 600_000) : 0;
  useEffect(() => {
    if (!route) { trip.set({ wx: { state: 'idle', points: [], alerts: [], beyond: false } }); return; }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      const cum = cumulative(route.coords);
      const step = Math.max(90, route.miles / 16);
      const miles: number[] = [];
      for (let m = 0; m < route.miles - step / 3; m += step) miles.push(m);
      miles.push(route.miles);
      const t0 = Date.now();
      const p = trip.get().plan;
      const samples = miles.map((mile) => {
        const [lat, lon] = pointAtMiles(route, cum, mile);
        const atMs = p ? timeAtMile(p.segments, mile, p.etaMs) : t0 + (mile / TRUCK_MPH) * 3_600_000;
        return { lat, lon, mile, atMs };
      });
      trip.set((s) => ({ wx: { ...s.wx, state: 'loading' } }));
      const alertPts = samples.filter((_, i) => i % 2 === 0 || i === samples.length - 1).slice(0, 10);
      Promise.all([fetchRouteWeather(samples, ac.signal), fetchAlerts(alertPts, ac.signal)])
        .then(([points, alerts]) => { if (!ac.signal.aborted) trip.set({ wx: { state: 'ok', points, alerts, beyond: points.length < samples.length } }); })
        .catch(() => { if (!ac.signal.aborted) trip.set({ wx: { state: 'fail', points: [], alerts: [], beyond: false } }); });
    }, 600);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [route, etaKey]);
}
