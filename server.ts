import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { app } from './server/app.ts';
import { seedInitialCurriculum } from './server/seed.ts';

async function startServer() {
  seedInitialCurriculum().catch((err) => {
    console.warn('Firestore initial curriculum seed deferred:', err instanceof Error ? err.message : String(err));
  });

  const port = Number(process.env.PORT) || 3000;
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use('/@vite/client', async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result) {
          const code = result.code
            .replace('transport.connect(createHMRHandler(handleMessage));', '/* HMR WebSocket disabled in preview */')
            .replace('else throw new SendBeforeConnectError("send was called before connect");', 'else return;')
            .replace('else throw new SendBeforeConnectError("invoke was called before connect");', 'else return;');
          res.status(200).type('application/javascript').send(code);
          return;
        }
      } catch {
        // Fallback to standard Vite middleware
      }
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`NuEra Clinical Nutrition Academy listening on http://0.0.0.0:${port}`);
  });
}

startServer();
