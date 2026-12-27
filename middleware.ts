/**
 * Vercel Routing Middleware: runs before every page, file and /api function.
 * With SITE_PRIVATE=1 only people signed in with an e-mail on ALLOWED_EMAILS get through
 * (rules in api/_lib/gate.mjs, the same code the local servers use).
 */
import { next } from '@vercel/functions';
// @ts-ignore plain JS module shared with the local servers
import { siteGate } from './api/_lib/gate.mjs';

export const config = { runtime: 'nodejs' };

export default function middleware(request: Request): Response {
  const u = new URL(request.url);
  const g = siteGate({
    url: u.pathname + u.search,
    method: request.method,
    headers: {
      cookie: request.headers.get('cookie') ?? undefined,
      accept: request.headers.get('accept') ?? undefined,
      'sec-fetch-mode': request.headers.get('sec-fetch-mode') ?? undefined,
    },
  });
  if (g.pass) return next();
  if (g.location) return new Response(null, { status: g.status, headers: { Location: g.location, 'Cache-Control': 'no-store' } });
  return new Response(g.status === 503 ? 'Sign-in is not set up' : 'Sign in first', { status: g.status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}
