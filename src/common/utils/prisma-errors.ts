import { Prisma } from '@prisma/client';

/** True when a write failed because a UNIQUE constraint was violated (Prisma code P2002). */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
