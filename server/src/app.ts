import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { askRouter } from './routes/ask.js';
import { chatRouter } from './routes/chat.js';
import { matchesRouter } from './routes/matches.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CLIENT_DIST_DIR = path.resolve(__dirname, '../../client/dist');

export function createApp(
  configureRoutes?: (app: express.Express) => void,
  clientDistDir = DEFAULT_CLIENT_DIST_DIR
) {
  const app = express();

  app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json());

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);
  app.use('/api/matches', chatRouter);
  app.use('/api/matches', askRouter);

  if (configureRoutes) {
    configureRoutes(app);
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Static client hook: serve built React app if present, else plain landing page at '/'
  const indexHtmlPath = path.join(clientDistDir, 'index.html');
  if (fs.existsSync(clientDistDir) && fs.existsSync(indexHtmlPath)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  } else {
    app.get('/', (_req, res) => {
      res.type('text/plain').send('Krikbuzz Live API is running. Health: /api/health');
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }

    const mongoErr = err as { code?: number };
    if (mongoErr?.code === 11000) {
      res.status(409).json({ error: 'Duplicate resource' });
      return;
    }

    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
