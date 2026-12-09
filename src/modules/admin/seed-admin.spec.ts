import { compare } from 'bcryptjs';
import { UserRole, UserStatus, KycStatus, User } from '@prisma/client';
import { seedAdmin, SeedAdminPrisma } from './seed-admin';

describe('Administrator Seed Final Hardening and Safe Projection', () => {
  let mockPrisma: SeedAdminPrisma & { user: { update?: jest.Mock } };
  let mockUsers: Map<string, User>;
  let mockUpdateSpy: jest.Mock;

  const validConfig = {
    email: 'admin@goldin.example.com',
    password: 'super-secure-admin-password-123',
    phone: '9812345678',
    fullName: 'System Administrator',
  };

  const createMockUser = (overrides: Partial<User> = {}): User => ({
    id: 'user-uuid-1',
    email: validConfig.email,
    phone: '+9779812345678',
    passwordHash: '$2a$12$existingHashedPasswordString1234567890123456789012345',
    fullName: 'Existing User',
    role: 'SUPER_ADMIN' as UserRole,
    status: 'ACTIVE' as UserStatus,
    kycStatus: 'APPROVED' as KycStatus,
    failedLoginAttempts: 0,
    lockedUntil: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });

  beforeEach(() => {
    mockUsers = new Map<string, User>();
    mockUpdateSpy = jest.fn();

    mockPrisma = {
      user: {
        findUnique: jest.fn(async ({ where }) => {
          if (where.email) {
            for (const user of mockUsers.values()) {
              if (user.email === where.email) return user;
            }
          }
          if (where.phone) {
            for (const user of mockUsers.values()) {
              if (user.phone === where.phone) return user;
            }
          }
          return null;
        }),
        create: jest.fn(async ({ data }) => {
          const user = createMockUser({ ...(data as Partial<User>), id: `user-${Date.now()}` });
          mockUsers.set(user.id, user);
          return user;
        }),
        update: mockUpdateSpy,
      },
    };
  });

  it('1. First-time administrator creation: provisions a new SUPER_ADMIN with safe return projection', async () => {
    const result = await seedAdmin(mockPrisma, validConfig);

    expect(result.action).toBe('CREATED');
    expect(result.user.email).toBe(validConfig.email);
    expect(result.user.phone).toBe('+9779812345678');
    expect(result.user.role).toBe('SUPER_ADMIN');
    expect(result.user.status).toBe('ACTIVE');
    expect(result.user.kycStatus).toBe('APPROVED');
    expect(result.message).toBe(`Initial super administrator created for ${validConfig.email}.`);

    // Verify passwordHash and internal fields are never exposed in returned user
    expect('passwordHash' in result.user).toBe(false);
    expect((result.user as unknown as Record<string, unknown>).passwordHash).toBeUndefined();
    expect((result.user as unknown as Record<string, unknown>).failedLoginAttempts).toBeUndefined();
    expect((result.user as unknown as Record<string, unknown>).lockedUntil).toBeUndefined();

    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('2. Password is cryptographically hashed internally but never returned in result', async () => {
    const result = await seedAdmin(mockPrisma, validConfig);

    // Verify Prisma create was given the hashed password internally
    const createCall = (mockPrisma.user.create as jest.Mock).mock.calls[0][0];
    const storedHash = createCall.data.passwordHash;

    expect(storedHash).not.toBe(validConfig.password);
    expect(storedHash).toMatch(/^\$2[aby]\$12\$/); // Cost factor 12
    const isValid = await compare(validConfig.password, storedHash);
    expect(isValid).toBe(true);

    // Verify password and hash are absent from message and returned user
    expect(result.message).not.toContain(validConfig.password);
    expect(result.message).not.toContain(storedHash);
    expect('passwordHash' in result.user).toBe(false);
  });

  it('3. Existing email with matching phone: preserves account without returning passwordHash', async () => {
    const existing = createMockUser({
      email: validConfig.email,
      phone: '+9779812345678',
      passwordHash: '$2a$12$originalUnchangedPasswordHash12345',
    });
    mockUsers.set(existing.id, existing);

    const result = await seedAdmin(mockPrisma, validConfig);

    expect(result.action).toBe('PRESERVED');
    expect(result.user.id).toBe(existing.id);

    // Returned user excludes passwordHash
    expect('passwordHash' in result.user).toBe(false);
    expect((result.user as unknown as Record<string, unknown>).passwordHash).toBeUndefined();

    // Internal database record preserves original password hash
    expect(mockUsers.get(existing.id)?.passwordHash).toBe('$2a$12$originalUnchangedPasswordHash12345');

    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockUpdateSpy).not.toHaveBeenCalled();
    expect(result.message).toBe(`Admin account for ${validConfig.email} already exists. Existing account preserved without modification.`);
  });

  it('4. Safe return projection shape: strictly limits returned fields across CREATED and PRESERVED flows', async () => {
    const expectedKeys = ['email', 'fullName', 'id', 'kycStatus', 'phone', 'role', 'status'].sort();

    // CREATED flow projection check
    const createdResult = await seedAdmin(mockPrisma, validConfig);
    expect(Object.keys(createdResult.user).sort()).toEqual(expectedKeys);
    expect('passwordHash' in createdResult.user).toBe(false);

    // PRESERVED flow projection check
    const preservedResult = await seedAdmin(mockPrisma, validConfig);
    expect(Object.keys(preservedResult.user).sort()).toEqual(expectedKeys);
    expect('passwordHash' in preservedResult.user).toBe(false);
  });

  it('5. Existing email with a different phone: fails safely with configuration error without leaking details', async () => {
    const existing = createMockUser({
      email: validConfig.email,
      phone: '+9779899999999', // Different phone
    });
    mockUsers.set(existing.id, existing);

    await expect(seedAdmin(mockPrisma, validConfig)).rejects.toThrow(
      'Configured admin phone does not match the phone registered for this account.',
    );
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('6. Existing user fields remain unchanged: preserves role, status, KYC status, passwordHash, and fullName', async () => {
    const existing = createMockUser({
      fullName: 'Original Custom Name',
      role: 'ADMIN' as UserRole,
      status: 'SUSPENDED' as UserStatus,
      kycStatus: 'REJECTED' as KycStatus,
      failedLoginAttempts: 3,
      passwordHash: '$2a$12$originalUntouchedHash1234567890',
    });
    mockUsers.set(existing.id, existing);

    const result = await seedAdmin(mockPrisma, {
      ...validConfig,
      fullName: 'Attempted Change Name',
      password: 'new-attempted-password-12345',
    });

    expect(result.action).toBe('PRESERVED');
    expect(result.user.fullName).toBe('Original Custom Name');
    expect(result.user.role).toBe('ADMIN'); // Role not promoted
    expect(result.user.status).toBe('SUSPENDED'); // Status not reactivated
    expect(result.user.kycStatus).toBe('REJECTED'); // KYC status untouched

    // Returned object does not contain passwordHash or failedLoginAttempts
    expect('passwordHash' in result.user).toBe(false);
    expect('failedLoginAttempts' in result.user).toBe(false);

    // Internal database record remains untouched
    const internal = mockUsers.get(existing.id);
    expect(internal?.passwordHash).toBe('$2a$12$originalUntouchedHash1234567890');
    expect(internal?.failedLoginAttempts).toBe(3);

    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('7. Existing CUSTOMER is not elevated to SUPER_ADMIN', async () => {
    const existingCustomer = createMockUser({ role: 'CUSTOMER' });
    mockUsers.set(existingCustomer.id, existingCustomer);

    const result = await seedAdmin(mockPrisma, validConfig);

    expect(result.action).toBe('PRESERVED');
    expect(result.user.role).toBe('CUSTOMER');
    expect('passwordHash' in result.user).toBe(false);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('8. Concurrent execution: P2002 conflict resolves to PRESERVED when consistent account appears', async () => {
    let callCount = 0;
    const consistentUser = createMockUser();

    mockPrisma.user.findUnique = jest.fn(async ({ where }) => {
      callCount++;
      if (callCount <= 2) return null;
      if (where.email === consistentUser.email) return consistentUser;
      if (where.phone === consistentUser.phone) return consistentUser;
      return null;
    });

    const p2002Error = Object.assign(new Error('Unique constraint failed on users_email_key'), {
      code: 'P2002',
    });
    mockPrisma.user.create = jest.fn().mockRejectedValue(p2002Error);

    const result = await seedAdmin(mockPrisma, validConfig);

    expect(result.action).toBe('PRESERVED');
    expect(result.user.id).toBe(consistentUser.id);
    expect('passwordHash' in result.user).toBe(false);
    expect(result.message).toBe(`Admin account for ${validConfig.email} already exists. Existing account preserved without modification.`);
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('9. Concurrent execution: P2002 where post-conflict email and phone lookups return different user IDs fails safely', async () => {
    let callCount = 0;
    const userWithEmail = createMockUser({
      id: 'user-email-id-100',
      email: validConfig.email,
      phone: '+9779800000001',
    });
    const userWithPhone = createMockUser({
      id: 'user-phone-id-200',
      email: 'different-owner@goldin.example.com',
      phone: '+9779812345678',
    });

    mockPrisma.user.findUnique = jest.fn(async ({ where }) => {
      callCount++;
      if (callCount <= 2) return null;
      if (where.email === validConfig.email) return userWithEmail;
      if (where.phone === '+9779812345678') return userWithPhone;
      return null;
    });

    const p2002Error = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    mockPrisma.user.create = jest.fn().mockRejectedValue(p2002Error);

    await expect(seedAdmin(mockPrisma, validConfig)).rejects.toThrow(
      'Configured admin phone is already registered to another account.',
    );
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('10. Concurrent execution: P2002 caused by phone collision with another account fails safely', async () => {
    let callCount = 0;
    const collidingUser = createMockUser({
      id: 'colliding-user-uuid',
      email: 'other-user@goldin.example.com',
      phone: '+9779812345678',
    });

    mockPrisma.user.findUnique = jest.fn(async ({ where }) => {
      callCount++;
      if (callCount <= 2) return null;
      if (where.phone === collidingUser.phone) return collidingUser;
      return null;
    });

    const p2002Error = Object.assign(new Error('Unique constraint failed on users_phone_key'), {
      code: 'P2002',
    });
    mockPrisma.user.create = jest.fn().mockRejectedValue(p2002Error);

    await expect(seedAdmin(mockPrisma, validConfig)).rejects.toThrow(
      'Configured admin phone is already registered to another account.',
    );
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('11. Concurrent execution: unresolvable unique constraint conflict fails with clear error', async () => {
    let callCount = 0;
    mockPrisma.user.findUnique = jest.fn(async () => {
      callCount++;
      return null;
    });

    const p2002Error = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    mockPrisma.user.create = jest.fn().mockRejectedValue(p2002Error);

    await expect(seedAdmin(mockPrisma, validConfig)).rejects.toThrow(
      'Administrator provisioning failed due to an unresolvable unique constraint conflict.',
    );
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('12. Database error handling: non-P2002 database error is rethrown unchanged', async () => {
    const dbError = Object.assign(new Error('Connection pool exhausted or DB down'), {
      code: 'P1001',
    });
    mockPrisma.user.create = jest.fn().mockRejectedValue(dbError);

    await expect(seedAdmin(mockPrisma, validConfig)).rejects.toThrow('Connection pool exhausted or DB down');
    expect(mockPrisma.user.findUnique).toHaveBeenCalledTimes(2);
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('13. Verification: seedAdmin never invokes prisma.user.update under any execution flow', async () => {
    // 1. Create flow
    await seedAdmin(mockPrisma, validConfig);
    expect(mockUpdateSpy).not.toHaveBeenCalled();

    // 2. Preserved flow
    await seedAdmin(mockPrisma, validConfig);
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('14. Pre-creation phone collision: fails safely when phone belongs to another account', async () => {
    const otherUser = createMockUser({
      id: 'other-user-uuid',
      email: 'different@goldin.example.com',
      phone: '+9779812345678',
    });
    mockUsers.set(otherUser.id, otherUser);

    await expect(seedAdmin(mockPrisma, validConfig)).rejects.toThrow(
      'Configured admin phone is already registered to another account.',
    );
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockUpdateSpy).not.toHaveBeenCalled();
  });

  it('15. Configuration validation: rejects invalid, missing, or insecure admin configurations', async () => {
    await expect(seedAdmin(mockPrisma, { ...validConfig, email: '' })).rejects.toThrow(
      /Set a real ADMIN_EMAIL/,
    );

    await expect(seedAdmin(mockPrisma, { ...validConfig, password: '' })).rejects.toThrow(
      /Set a real ADMIN_EMAIL and an ADMIN_PASSWORD/,
    );

    await expect(seedAdmin(mockPrisma, { ...validConfig, password: 'short-pwd' })).rejects.toThrow(
      /at least 12 characters/,
    );

    await expect(seedAdmin(mockPrisma, { ...validConfig, password: 'CHANGE_ME_NOW_123' })).rejects.toThrow(
      /Set a real ADMIN_EMAIL and an ADMIN_PASSWORD/,
    );

    await expect(seedAdmin(mockPrisma, { ...validConfig, phone: 'invalid-phone' })).rejects.toThrow(
      /Set a valid ADMIN_PHONE/,
    );
  });
});
