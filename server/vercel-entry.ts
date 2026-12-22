import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from './app.ts';

export const config = {
  maxDuration: 30,
};

/**
 * Vercel serverless entry point wrapping the shared Express app.
 * Reconstructs the original /api/* request path when Vercel routes
 * through `/server/vercel-entry.ts?__apiPath=...`, preserving query parameters.
 */
export default function handler(req: IncomingMessage & { originalUrl?: string; query?: unknown }, res: ServerResponse) {
  const rawUrl = req.url || '/';
  const parsed = new URL(rawUrl, 'http://localhost');

  if (parsed.searchParams.has('__apiPath')) {
    const apiPath = (parsed.searchParams.get('__apiPath') || '').replace(/^\/+/, '');
    parsed.searchParams.delete('__apiPath');
    const qs = parsed.searchParams.toString();
    const reconstructed = `/api/${apiPath}${qs ? `?${qs}` : ''}`;
    req.url = reconstructed;
    req.originalUrl = reconstructed;
    delete req.query;
  }

  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
