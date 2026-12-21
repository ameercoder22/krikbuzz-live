import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 60000,
    env: {
      MONGO_URI: 'mongodb://127.0.0.1:27017/krikbuzz-test',
    },
  },
});
