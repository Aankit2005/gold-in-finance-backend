import { Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule, ThrottlerStorageService } from '@nestjs/throttler';
import { ExecutionContext } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { HealthController } from '../health/health.controller';
import { GoldPricingController } from '../gold-pricing/gold-pricing.controller';
import { PaymentsController } from '../payments/payments.controller';

describe('SEC-02: Authentication Endpoint Rate Limiting', () => {
  const STRICT_LIMIT = 5;
  const STRICT_TTL = 60_000;

  describe('Route-Specific Throttle Metadata', () => {
    it('enforces 5 requests per 60 seconds on POST /auth/register', () => {
      const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.register);
      const ttl = Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.register);
      const path = Reflect.getMetadata('path', AuthController.prototype.register);

      expect(limit).toBe(STRICT_LIMIT);
      expect(ttl).toBe(STRICT_TTL);
      expect(path).toBe('register');
    });

    it('enforces 5 requests per 60 seconds on POST /auth/login', () => {
      const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.login);
      const ttl = Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.login);
      const path = Reflect.getMetadata('path', AuthController.prototype.login);

      expect(limit).toBe(STRICT_LIMIT);
      expect(ttl).toBe(STRICT_TTL);
      expect(path).toBe('login');
    });

    it('enforces 5 requests per 60 seconds on POST /auth/resend-otp (and alias /auth/otp/resend)', () => {
      const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.resendOtp);
      const ttl = Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.resendOtp);
      const path = Reflect.getMetadata('path', AuthController.prototype.resendOtp);

      expect(limit).toBe(STRICT_LIMIT);
      expect(ttl).toBe(STRICT_TTL);
      expect(path).toEqual(['resend-otp', 'otp/resend']);
    });

    it('enforces 5 requests per 60 seconds on POST /auth/forgot-password (and alias /auth/password/reset/request)', () => {
      const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.forgotPassword);
      const ttl = Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.forgotPassword);
      const path = Reflect.getMetadata('path', AuthController.prototype.forgotPassword);

      expect(limit).toBe(STRICT_LIMIT);
      expect(ttl).toBe(STRICT_TTL);
      expect(path).toEqual(['forgot-password', 'password/reset/request']);
    });

    it('enforces 5 requests per 60 seconds on other sensitive OTP endpoints (verify-otp, reset-password)', () => {
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.verifyOtp)).toBe(STRICT_LIMIT);
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.verifyOtp)).toBe(STRICT_TTL);

      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.resetPassword)).toBe(STRICT_LIMIT);
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.resetPassword)).toBe(STRICT_TTL);
    });
  });

  describe('Unaffected Public Endpoints', () => {
    it('does not apply strict throttle limits to HealthController', () => {
      const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', HealthController.prototype.check);
      expect(limit).toBeUndefined(); // Inherits global 120 req/60s default
    });

    it('does not apply strict throttle limits to GoldPricingController public endpoints', () => {
      const rateLimit = Reflect.getMetadata('THROTTLER:LIMITdefault', GoldPricingController.prototype.currentRate);
      const historyLimit = Reflect.getMetadata('THROTTLER:LIMITdefault', GoldPricingController.prototype.history);

      expect(rateLimit).toBeUndefined();
      expect(historyLimit).toBeUndefined();
    });

    it('does not apply strict throttle limits to PaymentsController webhook endpoint', () => {
      const webhookLimit = Reflect.getMetadata('THROTTLER:LIMITdefault', PaymentsController.prototype.webhook);
      expect(webhookLimit).toBeUndefined();
    });

    it('does not apply strict throttle limits to POST /auth/refresh (inherits global 120 req/60s)', () => {
      const refreshLimit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.refresh);
      const refreshTtl = Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.refresh);

      expect(refreshLimit).toBeUndefined(); // Inherits global 120 req/60s default
      expect(refreshTtl).toBeUndefined();
    });
  });

  describe('ThrottlerGuard Functional Rate Limit Enforcement', () => {
    let guard: ThrottlerGuard;
    let storage: ThrottlerStorageService;
    let reflector: Reflector;

    beforeEach(async () => {
      reflector = new Reflector();
      storage = new ThrottlerStorageService();
      guard = new ThrottlerGuard(
        {
          throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
        },
        storage,
        reflector,
      );
      await guard.onModuleInit();
    });

    const createMockExecutionContext = (handler: any, clientIp: string): ExecutionContext => {
      return {
        getHandler: () => handler,
        getClass: () => AuthController,
        switchToHttp: () => ({
          getRequest: () => ({
            headers: {},
            ip: clientIp,
            socket: { remoteAddress: clientIp },
          }),
          getResponse: () => ({
            header: jest.fn(),
          }),
        }),
      } as unknown as ExecutionContext;
    };

    it('allows 5 consecutive requests to login and blocks the 6th request with 429', async () => {
      const clientIp = '192.168.1.100';
      const context = createMockExecutionContext(AuthController.prototype.login, clientIp);

      for (let i = 1; i <= 5; i++) {
        const allowed = await guard.canActivate(context);
        expect(allowed).toBe(true);
      }

      // 6th request must be rejected
      await expect(guard.canActivate(context)).rejects.toThrow();
    });

    it('tracks throttler state per IP address independently', async () => {
      const ipA = '10.0.0.1';
      const ipB = '10.0.0.2';

      const contextA = createMockExecutionContext(AuthController.prototype.register, ipA);
      const contextB = createMockExecutionContext(AuthController.prototype.register, ipB);

      // Exhaust IP A's quota
      for (let i = 1; i <= 5; i++) {
        expect(await guard.canActivate(contextA)).toBe(true);
      }
      await expect(guard.canActivate(contextA)).rejects.toThrow();

      // IP B must still be allowed to make requests
      expect(await guard.canActivate(contextB)).toBe(true);
    });
  });
});
