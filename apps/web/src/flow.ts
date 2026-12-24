import type { Map as MLMap } from 'maplibre-gl';

/**
 * Chevrons flowing along the route, Google-Maps-navigation style, drawn on a canvas over the map.
 * Positions come from the live camera every frame, so they stay glued to the route while zooming,
 * panning or turning the globe.
 */
const SPACING = 44; // px between arrows
const SPEED = 54; // px per second

const FRAME_MS = 1000 / 30; // smooth enough for a slow arrow drift, half the work of 60 fps

export class FlowOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private coords: [number, number][] = []; // [lon, lat]
  private raf = 0;
  private t0 = performance.now();
  private lastFrame = 0;
  private shownAt = 0;
  private still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  /** route on screen, thinned, with cumulative length: rebuilt only when the camera moves */
  private path: { x: number; y: number; s: number }[] = [];
  private dirty = true;
  private onMove = () => { this.dirty = true; this.wake(); };

  constructor(private map: MLMap) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'flow-canvas';
    map.getCanvasContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    map.on('move', this.onMove);
    map.on('resize', this.onMove);
  }

  /** [lat, lon] pairs, like the rest of the app. Empty = no arrows. */
  setRoute(latLon: [number, number][], delayMs = 1100) {
    this.coords = latLon.map(([lat, lon]) => [lon, lat]);
    this.shownAt = performance.now() + delayMs;
    this.dirty = true;
    this.wake();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.map.off('move', this.onMove);
    this.map.off('resize', this.onMove);
    this.canvas.remove();
  }

  /** The loop runs only while there is something to draw; no route = no work at all. */
  private wake() {
    if (this.raf) return;
    const tick = (now: number) => {
      this.raf = 0;
      if (now - this.lastFrame >= FRAME_MS || this.dirty) { this.lastFrame = now; this.draw(now); }
      const animating = this.coords.length >= 2 && (!this.still || now < this.shownAt + 700);
      if (animating) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private project() {
    const { map } = this;
    const w = this.canvas.clientWidth || map.getCanvas().clientWidth, h = this.canvas.clientHeight || map.getCanvas().clientHeight;
    const pad = 60;
    const out: { x: number; y: number; s: number }[] = [];
    let dist = 0;
    let prev = this.coords.length ? map.project(this.coords[0] as [number, number]) : null;
    if (prev) out.push({ x: prev.x, y: prev.y, s: 0 });
    for (let i = 1; prev && i < this.coords.length; i++) {
      const p = map.project(this.coords[i] as [number, number]);
      const len = Math.hypot(p.x - prev.x, p.y - prev.y);
      if (len < 2 && i < this.coords.length - 1) continue; // ~1 point per 2 px on screen
      dist += len;
      const off = (prev.x < -pad && p.x < -pad) || (prev.x > w + pad && p.x > w + pad) || (prev.y < -pad && p.y < -pad) || (prev.y > h + pad && p.y > h + pad);
      out.push({ x: p.x, y: p.y, s: off || len > 4000 ? -dist : dist }); // negative = skip the segment ending here
      prev = p;
    }
    this.path = out;
    this.dirty = false;
  }

  private draw(now: number) {
    const { canvas, ctx, map } = this;
    const c = map.getCanvas();
    const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      this.dirty = true;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (this.coords.length < 2 || now < this.shownAt) return;
    if (this.dirty) this.project();
    ctx.globalAlpha = Math.min(1, (now - this.shownAt) / 600);

    const off = this.still ? 0 : (((now - this.t0) / 1000) * SPEED) % SPACING;
    ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#fff'; ctx.shadowColor = 'rgba(10,61,145,.9)'; ctx.shadowBlur = 3;
    ctx.beginPath();
    const P = this.path;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i];
      if (b.s < 0) continue;
      const s0 = Math.abs(a.s), s1 = b.s, len = s1 - s0;
      if (len <= 0.5) continue;
      const dx = b.x - a.x, dy = b.y - a.y, ux = dx / len, uy = dy / len;
      for (let d = Math.ceil((s0 - off) / SPACING) * SPACING + off; d < s1; d += SPACING) {
        const t = (d - s0) / len;
        const x = a.x + dx * t, y = a.y + dy * t;
        // chevron ">" pointing along the route
        ctx.moveTo(x - ux * 3 - uy * 4, y - uy * 3 + ux * 4);
        ctx.lineTo(x + ux * 2, y + uy * 2);
        ctx.lineTo(x - ux * 3 + uy * 4, y - uy * 3 - ux * 4);
      }
    }
    ctx.stroke();
  }
}
