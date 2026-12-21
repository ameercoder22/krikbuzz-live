import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';

export function createApp(configureRoutes?: (app: express.Express) => void) {
  const app = express();

  app.use(cors());
  app.use(express.json());

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter);

  if (configureRoutes) {
    configureRoutes(app);
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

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
