import { validateEnv } from './env.validation';

describe('Environment Validation Final Hardening', () => {
  const baseValidConfig: Record<string, unknown> = {
    NODE_ENV: 'development',
    PORT: '3000',
    APP_MODE: 'DEMO',
    DATABASE_URL: 'postgresql://gold:secret@localhost:5432/digital_gold?schema=public',
    JWT_ACCESS_SECRET: 'this-is-a-very-long-32-byte-secret-key-12345',
    MOCK_PAYMENT_WEBHOOK_SECRET: 'webhook-mock-secret-key-16',
    CLOUDINARY_CLOUD_NAME: 'test-cloud-name',
    CLOUDINARY_API_KEY: 'test-api-key-123456',
    CLOUDINARY_API_SECRET: 'test-api-secret-789012',
  };

  describe('1. Explicit NODE_ENV Validation', () => {
    it('accepts valid development environment', () => {
      const env = validateEnv({ ...baseValidConfig, NODE_ENV: 'development' });
      expect(env.NODE_ENV).toBe('development');
      expect(env.CORS_ORIGINS).toBe('http://localhost:3001');
    });

    it('accepts valid test environment', () => {
      const env = validateEnv({ ...baseValidConfig, NODE_ENV: 'test' });
      expect(env.NODE_ENV).toBe('test');
    });

    it('accepts valid production environment with explicit CORS origins', () => {
      const env = validateEnv({
        ...baseValidConfig,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://goldin.finance, https://admin.goldin.finance',
      });
      expect(env.NODE_ENV).toBe('production');
      expect(env.CORS_ORIGINS).toBe('https://goldin.finance, https://admin.goldin.finance');
    });

    it('rejects missing NODE_ENV (does not silently default to development)', () => {
      const { NODE_ENV, ...configWithoutNodeEnv } = baseValidConfig;
      expect(() => validateEnv(configWithoutNodeEnv)).toThrow(/NODE_ENV/);
    });

    it('rejects empty string NODE_ENV', () => {
      expect(() => validateEnv({ ...baseValidConfig, NODE_ENV: '' })).toThrow(/NODE_ENV/);
    });

    it('rejects invalid NODE_ENV (e.g. staging)', () => {
      expect(() => validateEnv({ ...baseValidConfig, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
    });
  });

  describe('2. Cloudinary Credentials Validation', () => {
    it('succeeds when all Cloudinary credentials are valid non-empty strings', () => {
      const env = validateEnv(baseValidConfig);
      expect(env.CLOUDINARY_CLOUD_NAME).toBe('test-cloud-name');
      expect(env.CLOUDINARY_API_KEY).toBe('test-api-key-123456');
      expect(env.CLOUDINARY_API_SECRET).toBe('test-api-secret-789012');
    });

    it('rejects missing CLOUDINARY_CLOUD_NAME', () => {
      const { CLOUDINARY_CLOUD_NAME, ...config } = baseValidConfig;
      expect(() => validateEnv(config)).toThrow(/CLOUDINARY_CLOUD_NAME is required/);
    });

    it('rejects empty or whitespace-only CLOUDINARY_CLOUD_NAME', () => {
      expect(() => validateEnv({ ...baseValidConfig, CLOUDINARY_CLOUD_NAME: '   ' })).toThrow(
        /CLOUDINARY_CLOUD_NAME is required and cannot be empty/,
      );
    });

    it('rejects missing CLOUDINARY_API_KEY', () => {
      const { CLOUDINARY_API_KEY, ...config } = baseValidConfig;
      expect(() => validateEnv(config)).toThrow(/CLOUDINARY_API_KEY is required/);
    });

    it('rejects empty or whitespace-only CLOUDINARY_API_KEY', () => {
      expect(() => validateEnv({ ...baseValidConfig, CLOUDINARY_API_KEY: '' })).toThrow(
        /CLOUDINARY_API_KEY is required and cannot be empty/,
      );
    });

    it('rejects missing CLOUDINARY_API_SECRET', () => {
      const { CLOUDINARY_API_SECRET, ...config } = baseValidConfig;
      expect(() => validateEnv(config)).toThrow(/CLOUDINARY_API_SECRET is required/);
    });

    it('rejects empty or whitespace-only CLOUDINARY_API_SECRET', () => {
      expect(() => validateEnv({ ...baseValidConfig, CLOUDINARY_API_SECRET: '  ' })).toThrow(
        /CLOUDINARY_API_SECRET is required and cannot be empty/,
      );
    });
  });

  describe('3. Strict Production CORS Validation', () => {
    const prodConfig = {
      ...baseValidConfig,
      NODE_ENV: 'production',
    };

    it('accepts single valid HTTPS origin: https://example.com', () => {
      const env = validateEnv({
        ...prodConfig,
        CORS_ORIGINS: 'https://example.com',
      });
      expect(env.CORS_ORIGINS).toBe('https://example.com');
    });

    it('accepts multiple valid HTTPS origins: https://goldin.finance, https://admin.goldin.finance', () => {
      const env = validateEnv({
        ...prodConfig,
        CORS_ORIGINS: 'https://goldin.finance, https://admin.goldin.finance',
      });
      expect(env.CORS_ORIGINS).toBe('https://goldin.finance, https://admin.goldin.finance');
    });

    it('rejects wildcard "*"', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: '*',
        }),
      ).toThrow('Production CORS allowlist cannot accept wildcard "*" when credentials are enabled.');
    });

    it('rejects URL path: https://example.com/path', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://example.com/path',
        }),
      ).toThrow(/cannot contain a URL path/);
    });

    it('rejects query string: https://example.com?x=1', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://example.com?x=1',
        }),
      ).toThrow(/cannot contain query strings/);
    });

    it('rejects URL fragment: https://example.com#fragment', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://example.com#fragment',
        }),
      ).toThrow(/cannot contain URL fragments/);
    });

    it('rejects credentials: https://user:password@example.com', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://user:password@example.com',
        }),
      ).toThrow(/cannot contain credentials/);
    });

    it('rejects localhost: https://localhost', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://localhost',
        }),
      ).toThrow(/cannot be localhost or loopback/);
    });

    it('rejects IPv4 loopback: https://127.0.0.1', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://127.0.0.1',
        }),
      ).toThrow(/cannot be localhost or loopback/);
    });

    it('rejects IPv6 loopback: https://[::1]', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://[::1]',
        }),
      ).toThrow(/cannot be localhost or loopback/);
    });

    it('rejects non-HTTPS protocol: http://example.com', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'http://example.com',
        }),
      ).toThrow(/must use HTTPS/);
    });

    it('rejects malformed origin URL: not-a-valid-url', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'not-a-valid-url',
        }),
      ).toThrow(/malformed/);
    });

    it('rejects empty list entry with trailing comma: https://example.com,', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://example.com,',
        }),
      ).toThrow(/cannot contain empty entries or consecutive\/leading\/trailing commas/);
    });

    it('rejects empty list entry with leading comma: ,https://example.com', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: ',https://example.com',
        }),
      ).toThrow(/cannot contain empty entries or consecutive\/leading\/trailing commas/);
    });

    it('rejects consecutive commas: https://example.com,,https://other.com', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://example.com,,https://other.com',
        }),
      ).toThrow(/cannot contain empty entries or consecutive\/leading\/trailing commas/);
    });

    it('rejects whitespace-only entry in comma list: https://example.com, ,https://other.com', () => {
      expect(() =>
        validateEnv({
          ...prodConfig,
          CORS_ORIGINS: 'https://example.com, ,https://other.com',
        }),
      ).toThrow(/cannot contain empty entries or consecutive\/leading\/trailing commas/);
    });
  });

  describe('4. PORT Boundary and Range Validation', () => {
    it('accepts valid default PORT 3000', () => {
      const env = validateEnv(baseValidConfig);
      expect(env.PORT).toBe(3000);
    });

    it('accepts lower boundary PORT: 1', () => {
      const env = validateEnv({ ...baseValidConfig, PORT: '1' });
      expect(env.PORT).toBe(1);
    });

    it('accepts upper boundary PORT: 65535', () => {
      const env = validateEnv({ ...baseValidConfig, PORT: '65535' });
      expect(env.PORT).toBe(65535);
    });

    it('rejects PORT: 0', () => {
      expect(() => validateEnv({ ...baseValidConfig, PORT: '0' })).toThrow(/PORT/);
    });

    it('rejects negative PORT: -1 and -500', () => {
      expect(() => validateEnv({ ...baseValidConfig, PORT: '-1' })).toThrow(/PORT/);
      expect(() => validateEnv({ ...baseValidConfig, PORT: '-500' })).toThrow(/PORT/);
    });

    it('rejects PORT exceeding 65535: 65536 and 70000', () => {
      expect(() => validateEnv({ ...baseValidConfig, PORT: '65536' })).toThrow(/PORT/);
      expect(() => validateEnv({ ...baseValidConfig, PORT: '70000' })).toThrow(/PORT/);
    });

    it('rejects decimal PORT: 3000.5', () => {
      expect(() => validateEnv({ ...baseValidConfig, PORT: '3000.5' })).toThrow(/PORT/);
    });

    it('rejects non-numeric PORT: not-a-number', () => {
      expect(() => validateEnv({ ...baseValidConfig, PORT: 'not-a-number' })).toThrow(/PORT/);
    });
  });

  describe('5. Preservation of Existing Security Rules and Secrets', () => {
    it('rejects APP_MODE=LIVE (startup rejection)', () => {
      expect(() =>
        validateEnv({
          ...baseValidConfig,
          APP_MODE: 'LIVE',
        }),
      ).toThrow('APP_MODE=LIVE is disabled until legal, supplier and payment approvals are in place.');
    });

    it('rejects invalid APP_MODE value', () => {
      expect(() =>
        validateEnv({
          ...baseValidConfig,
          APP_MODE: 'STAGING',
        }),
      ).toThrow(/APP_MODE/);
    });

    it('rejects JWT_ACCESS_SECRET shorter than 32 characters', () => {
      expect(() =>
        validateEnv({
          ...baseValidConfig,
          JWT_ACCESS_SECRET: 'short-secret-under-32-chars',
        }),
      ).toThrow(/must be at least 32 characters/);
    });

    it('rejects MOCK_PAYMENT_WEBHOOK_SECRET shorter than 16 characters', () => {
      expect(() =>
        validateEnv({
          ...baseValidConfig,
          MOCK_PAYMENT_WEBHOOK_SECRET: 'short-secret-15',
        }),
      ).toThrow(/must be at least 16 characters/);
    });

    it('rejects missing DATABASE_URL', () => {
      const { DATABASE_URL, ...config } = baseValidConfig;
      expect(() => validateEnv(config)).toThrow(/DATABASE_URL/);
    });

    it('rejects non-positive JWT TTL or refresh token TTL', () => {
      expect(() =>
        validateEnv({
          ...baseValidConfig,
          JWT_ACCESS_TTL_MINUTES: '0',
        }),
      ).toThrow(/JWT_ACCESS_TTL_MINUTES/);

      expect(() =>
        validateEnv({
          ...baseValidConfig,
          REFRESH_TOKEN_TTL_DAYS: '-1',
        }),
      ).toThrow(/REFRESH_TOKEN_TTL_DAYS/);
    });

    it('succeeds when REDIS_URL is omitted (Redis is purely optional)', () => {
      const env = validateEnv(baseValidConfig);
      expect(env.REDIS_URL).toBeUndefined();
    });

    it('succeeds when optional REDIS_URL is provided', () => {
      const env = validateEnv({
        ...baseValidConfig,
        REDIS_URL: 'redis://localhost:6379',
      });
      expect(env.REDIS_URL).toBe('redis://localhost:6379');
    });
  });
});
