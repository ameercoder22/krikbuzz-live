import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 60000,
    // Each contract file starts its own mongod; running them in parallel made timing tests flaky.
    fileParallelism: false,
    env: {
      MONGOMS_VERSION: process.env.MONGOMS_VERSION ?? '8.2.6',
      MONGO_URI: 'mongodb://127.0.0.1:27017/krikbuzz-test',
      // Overrides a real key in a developer's .env: tests must never call Gemini.
      GEMINI_API_KEY: '',
    },
  },
});
