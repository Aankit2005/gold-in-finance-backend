import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../../prisma/prisma.service';

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(
    input: {
      actorId?: string | null;
      action: string;
      entityType: string;
      entityId?: string | null;
      metadata?: Prisma.InputJsonValue;
      ip?: string | null;
    },
    tx?: Tx,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.auditLog.create({
      data: {
        actorId: input.actorId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        metadata: input.metadata ?? Prisma.JsonNull,
        ip: input.ip ?? null,
      },
    });
  }
}
