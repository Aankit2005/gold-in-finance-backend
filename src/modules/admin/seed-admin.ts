import { Prisma, User, UserRole, UserStatus, KycStatus } from '@prisma/client';
import { hash } from 'bcryptjs';
import { normalizePhone } from '../../common/utils/identifier';

export interface SeedAdminInput {
  email?: string;
  password?: string;
  phone?: string;
  fullName?: string;
}

export type SeedAdminAction = 'CREATED' | 'PRESERVED';

/**
 * Safe projection of administrator account details.
 * Explicitly excludes passwordHash, security credentials, and internal timestamps.
 */
export interface SafeAdminUser {
  id: string;
  email: string;
  phone: string;
  fullName: string;
  role: UserRole;
  status: UserStatus;
  kycStatus: KycStatus;
}

export interface SeedAdminResult {
  action: SeedAdminAction;
  user: SafeAdminUser;
  message: string;
}

export interface SeedAdminPrisma {
  user: {
    findUnique(args: { where: { email?: string; phone?: string } }): Promise<User | null>;
    create(args: { data: Prisma.UserCreateInput }): Promise<User>;
  };
}

/** Converts an internal Prisma User record into a safe external projection. */
function toSafeAdminUser(user: User): SafeAdminUser {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    fullName: user.fullName,
    role: user.role,
    status: user.status,
    kycStatus: user.kycStatus,
  };
}

/**
 * Safely provisions the initial platform administrator.
 *
 * Invariants:
 * 1. Creates a new SUPER_ADMIN only when both email and phone are unassigned.
 * 2. If the email already belongs to an account, preserves every existing account field
 *    (role, status, password, KYC state, metadata) without modification.
 *    Never silently promotes an existing account or reactivates a suspended user.
 * 3. Enforces phone consistency: if the account exists, the configured phone must match
 *    the existing account's registered phone, otherwise fails safely without leaking details.
 * 4. Never overwrites an existing account's password.
 * 5. Fails safely if the configured phone belongs to another account.
 * 6. Handles concurrent execution and unique constraint collisions (P2002) safely:
 *    re-queries and preserves consistent accounts, or fails safely on collision.
 * 7. Never calls update under any circumstances.
 * 8. Rethrows any non-P2002 database error unchanged.
 * 9. Validates minimum password length (>= 12) and rejects placeholder passwords ('CHANGE_ME').
 * 10. Minimal messages; never logs or returns passwords or password hashes.
 * 11. Returns only safe, non-sensitive user fields in SeedAdminResult.
 */
export async function seedAdmin(
  prisma: SeedAdminPrisma,
  input: SeedAdminInput,
): Promise<SeedAdminResult> {
  const email = input.email?.toLowerCase().trim();
  const password = input.password;
  const rawPhone = input.phone ?? '';
  const phone = normalizePhone(rawPhone);
  const fullName = input.fullName?.trim() || 'Platform Admin';

  if (!email || !password || password.length < 12 || password.startsWith('CHANGE_ME')) {
    throw new Error('Set a real ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters before seeding.');
  }
  if (!phone) {
    throw new Error('Set a valid ADMIN_PHONE (e.g. 9812345678 or +9779812345678) before seeding.');
  }

  const existingByEmail = await prisma.user.findUnique({ where: { email } });
  const existingByPhone = await prisma.user.findUnique({ where: { phone } });

  // Scenario 1: Account with this email already exists
  if (existingByEmail) {
    if (existingByEmail.phone !== phone) {
      throw new Error('Configured admin phone does not match the phone registered for this account.');
    }

    return {
      action: 'PRESERVED',
      user: toSafeAdminUser(existingByEmail),
      message: `Admin account for ${email} already exists. Existing account preserved without modification.`,
    };
  }

  // Scenario 2: Email does not exist, but phone belongs to another account
  if (existingByPhone) {
    throw new Error('Configured admin phone is already registered to another account.');
  }

  // Scenario 3: Neither email nor phone exists -> create new SUPER_ADMIN
  const passwordHash = await hash(password, 12);

  try {
    const created = await prisma.user.create({
      data: {
        email,
        phone,
        fullName,
        passwordHash,
        role: 'SUPER_ADMIN',
        status: 'ACTIVE',
        kycStatus: 'APPROVED',
      },
    });

    return {
      action: 'CREATED',
      user: toSafeAdminUser(created),
      message: `Initial super administrator created for ${email}.`,
    };
  } catch (error: unknown) {
    // Narrow and handle Prisma unique constraint violation (P2002)
    const isP2002 =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: unknown }).code === 'P2002';

    if (isP2002) {
      const recheckEmail = await prisma.user.findUnique({ where: { email } });
      const recheckPhone = await prisma.user.findUnique({ where: { phone } });

      // If a consistent existing account was created concurrently
      if (recheckEmail && recheckPhone && recheckEmail.id === recheckPhone.id) {
        return {
          action: 'PRESERVED',
          user: toSafeAdminUser(recheckEmail),
          message: `Admin account for ${email} already exists. Existing account preserved without modification.`,
        };
      }

      // If post-conflict phone belongs to a different account (different ID or no email match)
      if (recheckPhone && (!recheckEmail || recheckPhone.id !== recheckEmail.id)) {
        throw new Error('Configured admin phone is already registered to another account.');
      }

      // If email exists but phone does not match
      if (recheckEmail && recheckEmail.phone !== phone) {
        throw new Error('Configured admin phone does not match the phone registered for this account.');
      }

      // Unresolvable unique constraint conflict
      throw new Error('Administrator provisioning failed due to an unresolvable unique constraint conflict.');
    }

    // Rethrow non-P2002 database error unchanged
    throw error;
  }
}
