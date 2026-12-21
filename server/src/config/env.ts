import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');

dotenv.config({ path: rootEnvPath });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGO_URI: z.string({ required_error: 'MONGO_URI is required' }).min(1, 'MONGO_URI is required'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').default('dev-secret-change-me-in-production-32ch'),
  JWT_EXPIRES_IN: z.string().min(1).default('7d'),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.live'),
  ADMIN_PASSWORD: z.string().min(8).default('admin123456'),
  ADMIN_NAME: z.string().min(1).default('Match Admin'),
  BALL_INTERVAL_MS: z.coerce.number().int().min(200).default(2500),
  INNINGS_MAX_OVERS: z.coerce.number().int().min(1).max(50).default(5),
  BALL_RETENTION_HOURS: z.coerce.number().positive().default(1),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_COMMENTARY_DAILY_CAP: z.coerce.number().int().nonnegative().default(500),
  GEMINI_QA_DAILY_CAP: z.coerce.number().int().nonnegative().default(200),
  GEMINI_MODERATION_DAILY_CAP: z.coerce.number().int().nonnegative().default(500),
  DNS_SERVERS: z.string().optional().default(''),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}

export const env = loadEnv();
