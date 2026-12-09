import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserRole, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('JwtAuthGuard (SEC-01 Account Status Enforcement)', () => {
  let guard: JwtAuthGuard;
  let reflector: jest.Mocked<Reflector>;
  let jwt: jest.Mocked<JwtService>;
  let prisma: { user: { findUnique: jest.Mock } };

  const validToken = 'valid-jwt-token-string';
  const userId = 'usr_12345678-abcd-ef01-2345-6789abcdef01';
  const adminId = 'adm_87654321-dcba-10fe-5432-10fedcba9876';

  const createMockContext = (options: {
    isPublic?: boolean;
    authHeader?: string;
  }): { context: ExecutionContext; request: any } => {
    const request: any = {
      headers: options.authHeader !== undefined ? { authorization: options.authHeader } : {},
    };

    reflector.getAllAndOverride.mockReturnValue(options.isPublic ?? false);

    const context: ExecutionContext = {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: jest.fn() as any,
        getNext: jest.fn() as any,
      }),
    } as any;

    return { context, request };
  };

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as jest.Mocked<Reflector>;

    jwt = {
      verifyAsync: jest.fn(),
    } as unknown as jest.Mocked<JwtService>;

    prisma = {
      user: {
        findUnique: jest.fn(),
      },
    };

    guard = new JwtAuthGuard(reflector, jwt, prisma as unknown as PrismaService);
  });

  describe('Public Routes', () => {
    it('allows access to public routes without checking token or querying database', async () => {
      const { context, request } = createMockContext({ isPublic: true });

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(jwt.verifyAsync).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(request.user).toBeUndefined();
    });
  });

  describe('Token & Header Validation', () => {
    it('throws UnauthorizedException when Authorization header is missing', async () => {
      const { context } = createMockContext({ authHeader: undefined });

      await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException when Authorization header does not start with Bearer ', async () => {
      const { context } = createMockContext({ authHeader: 'Basic xyz123' });

      await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
      expect(jwt.verifyAsync).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException when JWT verification fails or token is expired', async () => {
      const { context } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockRejectedValue(new Error('jwt expired'));

      await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException when token payload has no sub', async () => {
      const { context } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ role: 'CUSTOMER' as UserRole } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('Authoritative Account Status Enforcement', () => {
    it('allows active customer with valid JWT and populates request.user with authoritative DB role', async () => {
      const { context, request } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: userId, role: 'CUSTOMER' as UserRole });
      prisma.user.findUnique.mockResolvedValue({
        id: userId,
        status: 'ACTIVE' as UserStatus,
        role: 'CUSTOMER' as UserRole,
      });

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: userId },
        select: { id: true, status: true, role: true },
      });
      expect(request.user).toEqual({
        sub: userId,
        role: 'CUSTOMER',
      });
    });

    it('blocks suspended customer holding a previously issued valid JWT with ForbiddenException', async () => {
      const { context, request } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: userId, role: 'CUSTOMER' as UserRole });
      prisma.user.findUnique.mockResolvedValue({
        id: userId,
        status: 'SUSPENDED' as UserStatus,
        role: 'CUSTOMER' as UserRole,
      });

      await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
      await expect(guard.canActivate(context)).rejects.toThrow('This account is suspended.');
      expect(request.user).toBeUndefined();
    });

    it('blocks user with PENDING_VERIFICATION status holding a previously issued JWT with ForbiddenException', async () => {
      const { context } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: userId, role: 'CUSTOMER' as UserRole });
      prisma.user.findUnique.mockResolvedValue({
        id: userId,
        status: 'PENDING_VERIFICATION' as UserStatus,
        role: 'CUSTOMER' as UserRole,
      });

      await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
      await expect(guard.canActivate(context)).rejects.toThrow('Account is not active.');
    });

    it('blocks request with UnauthorizedException when user record does not exist in database', async () => {
      const { context, request } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: userId, role: 'CUSTOMER' as UserRole });
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
      expect(request.user).toBeUndefined();
    });
  });

  describe('Admin & Super-Admin Status Enforcement', () => {
    it('allows ACTIVE ADMIN with valid JWT', async () => {
      const { context, request } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: adminId, role: 'ADMIN' as UserRole });
      prisma.user.findUnique.mockResolvedValue({
        id: adminId,
        status: 'ACTIVE' as UserStatus,
        role: 'ADMIN' as UserRole,
      });

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(request.user).toEqual({
        sub: adminId,
        role: 'ADMIN',
      });
    });

    it('allows ACTIVE SUPER_ADMIN with valid JWT', async () => {
      const { context, request } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: adminId, role: 'SUPER_ADMIN' as UserRole });
      prisma.user.findUnique.mockResolvedValue({
        id: adminId,
        status: 'ACTIVE' as UserStatus,
        role: 'SUPER_ADMIN' as UserRole,
      });

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(request.user).toEqual({
        sub: adminId,
        role: 'SUPER_ADMIN',
      });
    });

    it('blocks SUSPENDED admin account with ForbiddenException', async () => {
      const { context } = createMockContext({ authHeader: `Bearer ${validToken}` });
      jwt.verifyAsync.mockResolvedValue({ sub: adminId, role: 'ADMIN' as UserRole });
      prisma.user.findUnique.mockResolvedValue({
        id: adminId,
        status: 'SUSPENDED' as UserStatus,
        role: 'ADMIN' as UserRole,
      });

      await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
      await expect(guard.canActivate(context)).rejects.toThrow('This account is suspended.');
    });
  });
});
