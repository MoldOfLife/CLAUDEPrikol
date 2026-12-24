import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore plain JS module shared with the Vercel function
import censusHandler from '../../api/census.mjs';
// @ts-ignore plain JS module shared with the Vercel function
import routeHandler from '../../api/route.mjs';
// @ts-ignore plain JS module shared with vercel.json (a test keeps them equal)
import { SECURITY_HEADERS } from '../../security/headers.mjs';

/** /api/census on the local servers too (on Vercel it is the function in /api). */
function localApi(): Plugin {
  // returns nothing on purpose: a returned function would be run by Vite as a late hook
  const mount = (server: { middlewares: { use: (path: string, fn: (req: any, res: any) => void) => void } }): void => {
    server.middlewares.use('/api/census', (req, res) => {
      req.url = '/api/census' + (req.url ?? '');
      void censusHandler(req, res);
    });
    server.middlewares.use('/api/route', (req, res) => {
      req.url = '/api/route' + (req.url ?? '');
      void routeHandler(req, res);
    });
  };
  return { name: 'local-api', configureServer: mount, configurePreviewServer: mount };
}

// The dev server needs an inline script for hot reload, so the strict CSP is used by preview / production only.
const { 'Content-Security-Policy': _csp, ...devHeaders } = SECURITY_HEADERS as Record<string, string>;

// Server-only keys for /api/route on the local servers (never VITE_*, never sent to the page).
const serverEnv = loadEnv('production', fileURLToPath(new URL('../..', import.meta.url)), '');
for (const k of ['HERE_API_KEY', 'VALHALLA_URL']) if (serverEnv[k] && !process.env[k]) process.env[k] = serverEnv[k];

export default defineConfig({
  plugins: [react(), localApi()],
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
