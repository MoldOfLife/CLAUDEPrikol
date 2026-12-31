import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore plain JS module shared with the Vercel function
import censusHandler from '../../api/census.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import pointsHandler from '../../api/points.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import routeHandler from '../../api/route.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import aiHandler from '../../api/ai.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import listsHandler from '../../api/lists.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import newsHandler from '../../api/news.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import mailHandler from '../../api/mail.mjs';
// @ts-ignore plain JS module shared with the Vercel functions
import { authRoute } from '../../api/_lib/auth.mjs';
// @ts-ignore plain JS module shared with /middleware.ts
import { nodeGate } from '../../api/_lib/gate.mjs';
// @ts-ignore plain JS module shared with vercel.json (a test keeps them equal)
import { SECURITY_HEADERS } from '../../security/headers.mjs';

/** /api/census on the local servers too (on Vercel it is the function in /api). */
function localApi(): Plugin {
  // returns nothing on purpose: a returned function would be run by Vite as a late hook
  const mount = (server: { middlewares: { use: (...a: any[]) => void } }): void => {
    // SITE_PRIVATE=1: the same team-only gate as on Vercel, before anything else is served
    server.middlewares.use((req: any, res: any, next: () => void) => { if (nodeGate(req, res)) next(); });
    server.middlewares.use('/api/census', (req, res) => {
      req.url = '/api/census' + (req.url ?? '');
      void censusHandler(req, res);
    });
    server.middlewares.use('/api/points', (req, res) => {
      req.url = '/api/points' + (req.url ?? '');
      void pointsHandler(req, res);
    });
    server.middlewares.use('/api/route', (req, res) => {
      req.url = '/api/route' + (req.url ?? '');
      void routeHandler(req, res);
    });
    server.middlewares.use('/api/auth', (req, res) => {
      req.url = '/api/auth' + (req.url ?? '');
      void authRoute(req, res);
    });
    server.middlewares.use('/api/ai', (req, res) => {
      req.url = '/api/ai' + (req.url ?? '');
      void aiHandler(req, res);
    });
    server.middlewares.use('/api/lists', (req, res) => {
      req.url = '/api/lists' + (req.url ?? '');
      void listsHandler(req, res);
    });
    server.middlewares.use('/api/news', (req, res) => {
      req.url = '/api/news' + (req.url ?? '');
      void newsHandler(req, res);
    });
    server.middlewares.use('/api/mail', (req, res) => {
      req.url = '/api/mail' + (req.url ?? '');
      void mailHandler(req, res);
    });
  };
  // the shared lists and the edited posts without a sign-in and a database, only on the servers of this computer (never set on Vercel)
  const local = (server: Parameters<typeof mount>[0]) => { process.env.LISTS_LOCAL = '1'; mount(server); };
  return { name: 'local-api', configureServer: local, configurePreviewServer: local };
}

/**
 * Document reading files (text recognition, PDF helpers) served from this site under /ocr/, never from a CDN.
 * Copied from node_modules at build time, not kept in git. The page loads them only on the first image or PDF import.
 */
const NM = fileURLToPath(new URL('../../node_modules/', import.meta.url));
const OCR_FILES: Record<string, string> = {
  'ocr/worker.min.js': 'tesseract.js/dist/worker.min.js',
  // legacy engine cores only (no LSTM variants): plain, SIMD and relaxed SIMD; the worker picks one
  'ocr/tesseract-core.wasm.js': 'tesseract.js-core/tesseract-core.wasm.js',
  'ocr/tesseract-core-simd.wasm.js': 'tesseract.js-core/tesseract-core-simd.wasm.js',
  'ocr/tesseract-core-relaxedsimd.wasm.js': 'tesseract.js-core/tesseract-core-relaxedsimd.wasm.js',
  'ocr/eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0/eng.traineddata.gz',
  'ocr/pdf.worker.min.mjs': 'pdfjs-dist/build/pdf.worker.min.mjs',
  // image decoders for scanned PDFs (no quickjs: PDF scripts never run)
  'ocr/pdf/openjpeg.wasm': 'pdfjs-dist/wasm/openjpeg.wasm',
  'ocr/pdf/jbig2.wasm': 'pdfjs-dist/wasm/jbig2.wasm',
  'ocr/pdf/qcms_bg.wasm': 'pdfjs-dist/wasm/qcms_bg.wasm',
};
for (const f of readdirSync(join(NM, 'pdfjs-dist/standard_fonts'))) OCR_FILES[`ocr/fonts/${f}`] = `pdfjs-dist/standard_fonts/${f}`;
const TYPES: Record<string, string> = { js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm', gz: 'application/octet-stream', pfb: 'application/octet-stream', ttf: 'font/ttf' };

function ocrFiles(): Plugin {
  return {
    name: 'ocr-files',
    configureServer(server) {
      server.middlewares.use((req: any, res: any, next: () => void) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\//, '');
        const src = OCR_FILES[path];
        if (!src || !existsSync(join(NM, src))) return next();
        res.setHeader('Content-Type', TYPES[path.split('.').pop()!] ?? 'application/octet-stream');
        res.setHeader('Content-Length', statSync(join(NM, src)).size);
        res.end(readFileSync(join(NM, src)));
      });
    },
    generateBundle() {
      for (const [fileName, src] of Object.entries(OCR_FILES)) this.emitFile({ type: 'asset', fileName, source: readFileSync(join(NM, src)) });
    },
  };
}

// The dev server needs an inline script for hot reload, so the strict CSP is used by preview / production only.
const { 'Content-Security-Policy': _csp, ...devHeaders } = SECURITY_HEADERS as Record<string, string>;

// Server-only settings for /api on the local servers (never VITE_*, never sent to the page).
const serverEnv = loadEnv('production', fileURLToPath(new URL('../..', import.meta.url)), '');
for (const k of ['HERE_API_KEY', 'VALHALLA_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'AUTH_SECRET', 'AUTH_ORIGIN', 'ALLOWED_EMAILS', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'SITE_PRIVATE', 'TEAM_NAMES', 'LISTS_ADMIN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) if (serverEnv[k] && !process.env[k]) process.env[k] = serverEnv[k];

export default defineConfig({
  plugins: [react(), localApi(), ocrFiles()],
  // MapLibre ships its own web worker next to its main file; pre-bundling would separate them.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  // Only this computer by default; `npm run dev:lan` / `serve:lan` open it to the local network on purpose.
  server: { host: '127.0.0.1', headers: devHeaders },
  preview: { host: '127.0.0.1', headers: SECURITY_HEADERS },
  // the map library is big and rarely changes: its own file stays cached in the browser across updates
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
});
