import './config/dns.js';
import http from 'node:http';
import { env } from './config/env.js';
import { connectDb } from './db/connect.js';
import { seedInitialData } from './db/seed.js';
import { createApp } from './app.js';
import { matchHub } from './services/realtime/hub.js';
import { reconcileMatchState, startDemoSimulator, stopDemoSimulator } from './services/simulator.js';

async function main() {
  await connectDb(env.MONGO_URI);
  await seedInitialData();
  await reconcileMatchState('demo');

  const app = createApp();
  const server = http.createServer(app);
  matchHub.attach(server);

  server.listen(env.PORT, () => {
    console.log(`Krikbuzz Live server listening on http://localhost:${env.PORT}`);
    startDemoSimulator('demo');
  });

  const shutdown = () => {
    stopDemoSimulator();
    matchHub.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
