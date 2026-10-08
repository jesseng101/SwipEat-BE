import 'dotenv/config';
import { z } from 'zod';

import { DEFAULT_GRACE_PERIOD_SECONDS } from './constants.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().url(),
  // Trailing slash stripped: CORS needs an exact origin and share links are
  // built as FRONTEND_URL + "/join/" + roomCode.
  FRONTEND_URL: z
    .string()
    .url()
    .transform((url) => url.replace(/\/+$/, '')),
  GRACE_PERIOD_SECONDS: z.coerce.number().int().positive().default(DEFAULT_GRACE_PERIOD_SECONDS),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    // Fail fast: a misconfigured server should never start.
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  return parsed.data;
}

export const env = loadEnv();
