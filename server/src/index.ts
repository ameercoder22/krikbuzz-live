import './config/dns.js';
import http from 'node:http';
import { env } from './config/env.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { seedInitialData } from './db/seed.js';
import { createApp } from './app.js';
import { backfillCommentary, commentaryQueue } from './services/ai/commentary.js';
import { matchHub } from './services/realtime/hub.js';
import {
  demoSimulator,
  reconcileOnStartup,
  setBallCommittedListener,
  startDemoSimulator,
  stopDemoSimulator,
} from './services/simulator.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main() {
  await connectDb(env.MONGO_URI);
  await seedInitialData();
  await reconcileOnStartup('demo', demoSimulator);

  setBallCommittedListener((ball, match) => commentaryQueue.enqueue(ball, match));
  await backfillCommentary('demo');

  const app = createApp();
  const server = http.createServer(app);
  matchHub.attach(server);

  server.listen(env.PORT, '0.0.0.0', () => {
    console.log(`Krikbuzz Live server listening on http://0.0.0.0:${env.PORT}`);
    startDemoSimulator('demo');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error('Forced exit after shutdown timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    try {
      stopDemoSimulator();
      await commentaryQueue.stop();
      await demoSimulator.release().catch((err) => {
        console.error('Error releasing simulator lease during shutdown:', err);
      });
      matchHub.close(1001, 'Server shutting down');
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      await disconnectDb();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      console.error('Error during graceful shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
