import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express } from 'express';

export const config = {
  maxDuration: 30,
};

let cachedApp: Express | null = null;

async function getApp(): Promise<Express> {
  if (cachedApp) return cachedApp;
  const mod = await import('./app.ts');
  cachedApp = mod.app;
  return cachedApp;
}

/**
 * Vercel serverless entry point wrapping the shared Express app.
 * Lazily loads the Express app so startup issues return a diagnostic JSON error
 * instead of an opaque FUNCTION_INVOCATION_FAILED page, and reconstructs the
 * original /api/* request path from `__apiPath`.
 */
export default async function handler(
  req: IncomingMessage & { originalUrl?: string; query?: unknown },
  res: ServerResponse
) {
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

  let app: Express;
  try {
    app = await getApp();
  } catch (err: unknown) {
    console.error('Failed to initialize Express app on Vercel:', err);
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : undefined;
    const rawMessage = err instanceof Error ? err.message : String(err);
    const safeDetail = /private_key|BEGIN .*KEY|service_account/i.test(rawMessage)
      ? 'Check server credential configuration in Vercel Environment Variables.'
      : rawMessage.slice(0, 200);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: 'Backend failed to initialize.',
          code,
          detail: safeDetail,
        })
      );
    }
    return;
  }

  return new Promise<void>((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    try {
      app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1], (err?: unknown) => {
        if (err) {
          console.error('Unhandled Express error on Vercel:', err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Server failed to handle API request.' }));
          }
        }
        resolve();
      });
    } catch (err) {
      console.error('Vercel handler error:', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Server failed to handle API request.' }));
      }
      resolve();
    }
  });
}
