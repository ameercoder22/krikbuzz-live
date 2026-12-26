import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');

dotenv.config({ path: rootEnvPath });

const DEV_JWT_DEFAULT = 'dev-secret-change-me-in-production-32ch';
const DEV_ADMIN_PASSWORD_DEFAULT = 'admin123456';

/** gemini-2.5-flash-lite returns 404 for new API keys, so this is the default and the fallback. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
/** A different model, because Google counts free-tier limits per model. */
export const DEFAULT_GEMINI_COMMENTARY_MODEL = 'gemini-3.1-flash-lite';

const JWT_EXPIRES_IN_PATTERN =
  /^((?:\d+(?:\.\d+)?)|(?:\.\d+))\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|y|yr|yrs|year|years)?$/i;

export function isValidJwtExpiresIn(value: string): boolean {
  const trimmed = value.trim();
  const match = JWT_EXPIRES_IN_PATTERN.exec(trimmed);
  if (!match) return false;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0;
}

function isPlaceholderSecret(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    lower.includes('change-me') ||
    lower.includes('changeme') ||
    lower.includes('dev-secret') ||
    lower.includes('placeholder') ||
    lower === DEV_ADMIN_PASSWORD_DEFAULT ||
    lower === 'password' ||
    lower === 'password123'
  );
}

function isPlaceholderEmail(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    lower.includes('example.com') ||
    lower.includes('change-me') ||
    lower.includes('placeholder')
  );
}

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGO_URI: z.string({ required_error: 'MONGO_URI is required' }).min(1, 'MONGO_URI is required'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default(DEV_JWT_DEFAULT),
  JWT_EXPIRES_IN: z
    .string()
    .trim()
    .min(1)
    .default('7d')
    .refine(isValidJwtExpiresIn, {
      message: 'JWT_EXPIRES_IN must be a valid positive duration (e.g. 7d, 12h, 3600)',
    }),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.live'),
  ADMIN_PASSWORD: z.string().min(8).default(DEV_ADMIN_PASSWORD_DEFAULT),
  ADMIN_NAME: z.string().min(1).default('Match Admin'),
  ADMIN_RESET_EXISTING: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
  BALL_INTERVAL_MS: z.coerce.number().int().min(200).default(2500),
  INNINGS_MAX_OVERS: z.coerce.number().int().min(1).max(50).default(5),
  BALL_RETENTION_HOURS: z.coerce.number().positive().default(1),
  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_MODEL: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || DEFAULT_GEMINI_MODEL),
  GEMINI_COMMENTARY_MODEL: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || DEFAULT_GEMINI_COMMENTARY_MODEL),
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

  const data = parsed.data;

  // Strict production validation (never prints actual secret values)
  if (data.NODE_ENV === 'production') {
    const prodIssues: string[] = [];

    if (!raw.JWT_SECRET || raw.JWT_SECRET.length < 32 || isPlaceholderSecret(raw.JWT_SECRET)) {
      prodIssues.push(
        'JWT_SECRET: must be explicitly set, at least 32 characters, and not a placeholder in production'
      );
    }

    if (!raw.ADMIN_EMAIL || isPlaceholderEmail(raw.ADMIN_EMAIL)) {
      prodIssues.push(
        'ADMIN_EMAIL: must be explicitly set and not a placeholder in production'
      );
    }

    if (
      !raw.ADMIN_PASSWORD ||
      raw.ADMIN_PASSWORD.length < 8 ||
      isPlaceholderSecret(raw.ADMIN_PASSWORD)
    ) {
      prodIssues.push(
        'ADMIN_PASSWORD: must be explicitly set, at least 8 characters, and not a placeholder in production'
      );
    }

    if (data.BALL_INTERVAL_MS >= 3000) {
      prodIssues.push('BALL_INTERVAL_MS: must be strictly under 3000 ms in production');
    }

    if (prodIssues.length > 0) {
      throw new Error(`Invalid production environment configuration: ${prodIssues.join('; ')}`);
    }
  }

  return data;
}

export const env = loadEnv();
