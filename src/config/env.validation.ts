import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production'], {
    errorMap: () => ({ message: 'NODE_ENV is required and must be development, test, or production' }),
  }),
  PORT: z.coerce
    .number({ invalid_type_error: 'PORT must be a number' })
    .int('PORT must be an integer')
    .min(1, 'PORT must be between 1 and 65535')
    .max(65535, 'PORT must be between 1 and 65535')
    .default(3000),
  APP_MODE: z.enum(['DEMO', 'LIVE']).default('DEMO'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().optional(),
  UPLOAD_DIR: z.string().default('./storage'),
  CORS_ORIGINS: z.string().default('http://localhost:3001'),
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_ACCESS_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  MOCK_PAYMENT_WEBHOOK_SECRET: z.string().min(16, 'must be at least 16 characters'),
  CLOUDINARY_CLOUD_NAME: z
    .string({ required_error: 'CLOUDINARY_CLOUD_NAME is required' })
    .trim()
    .min(1, 'CLOUDINARY_CLOUD_NAME is required and cannot be empty'),
  CLOUDINARY_API_KEY: z
    .string({ required_error: 'CLOUDINARY_API_KEY is required' })
    .trim()
    .min(1, 'CLOUDINARY_API_KEY is required and cannot be empty'),
  CLOUDINARY_API_SECRET: z
    .string({ required_error: 'CLOUDINARY_API_SECRET is required' })
    .trim()
    .min(1, 'CLOUDINARY_API_SECRET is required and cannot be empty'),
});

export type Env = z.infer<typeof envSchema>;

/** Fails fast at startup with a readable message if configuration is wrong. */
export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    const details = result.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration (check your .env):\n${details}`);
  }

  const data = result.data;

  // 1. Blueprint rule: no real-money functionality until legal and partner prerequisites are met.
  if (data.APP_MODE === 'LIVE') {
    throw new Error('APP_MODE=LIVE is disabled until legal, supplier and payment approvals are in place.');
  }

  // 2. Production configuration safeguards
  if (data.NODE_ENV === 'production') {
    const rawCors = config.CORS_ORIGINS;
    if (typeof rawCors !== 'string' || !rawCors.trim()) {
      throw new Error('CORS_ORIGINS must be explicitly configured in production.');
    }

    const rawEntries = data.CORS_ORIGINS.split(',');
    for (const raw of rawEntries) {
      if (raw.trim() === '') {
        throw new Error('Production CORS allowlist cannot contain empty entries or consecutive/leading/trailing commas.');
      }
    }

    const origins = rawEntries.map((s) => s.trim());
    if (origins.length === 0) {
      throw new Error('CORS_ORIGINS must be explicitly configured in production.');
    }

    for (const origin of origins) {
      if (origin === '*' || origin.includes('*')) {
        throw new Error('Production CORS allowlist cannot accept wildcard "*" when credentials are enabled.');
      }

      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        throw new Error(`Production CORS origin "${origin}" is malformed. Must be a valid absolute URL.`);
      }

      if (parsed.protocol !== 'https:') {
        throw new Error(`Production CORS origin "${origin}" must use HTTPS.`);
      }

      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '[::1]' ||
        host === '::1' ||
        host.endsWith('.localhost')
      ) {
        throw new Error(`Production CORS origin "${origin}" cannot be localhost or loopback address.`);
      }

      if (parsed.username || parsed.password) {
        throw new Error(`Production CORS origin "${origin}" cannot contain credentials (username or password).`);
      }

      if (parsed.search || origin.includes('?')) {
        throw new Error(`Production CORS origin "${origin}" cannot contain query strings.`);
      }

      if (parsed.hash || origin.includes('#')) {
        throw new Error(`Production CORS origin "${origin}" cannot contain URL fragments.`);
      }

      if (parsed.pathname !== '/' || origin.endsWith('/')) {
        throw new Error(`Production CORS origin "${origin}" cannot contain a URL path. Must represent an origin only.`);
      }

      if (origin !== parsed.origin) {
        throw new Error(`Production CORS origin "${origin}" must represent an origin only (expected "${parsed.origin}").`);
      }
    }
  }

  return data;
}
