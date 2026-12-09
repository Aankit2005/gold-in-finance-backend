import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { DomainError } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { KYC_DOCUMENT_TYPES, KycDocumentType } from './dto/kyc-document.dto';
import { SubmitKycDto } from './dto/kyc.dto';
import { FileStorage } from './file-storage';
import { sniffImage } from './file-type';

export const MAX_KYC_FILE_BYTES = 5 * 1024 * 1024;
const LABELS: Record<KycDocumentType, string> = { ID_FRONT: 'ID (front)', ID_BACK: 'ID (back)', SELFIE: 'a selfie' };

/** DEMO: details only, no document upload. A real KYC provider/doc storage plugs in here later. */
@Injectable()
export class KycService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly storage: FileStorage,
  ) {}

  // ───────── documents ─────────

  async uploadDocument(userId: string, type: KycDocumentType, file: { buffer: Buffer; size: number } | undefined) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.kycStatus === 'APPROVED') throw new BadRequestException('KYC is already approved.');
    if (!file || !file.buffer || file.size === 0) throw new DomainError('INVALID_FILE', 'Choose a photo to upload.');
    if (file.size > MAX_KYC_FILE_BYTES) throw new DomainError('FILE_TOO_LARGE', 'The photo is too large. Maximum size is 5 MB.');
    const detected = sniffImage(file.buffer);
    if (!detected) throw new DomainError('INVALID_FILE', 'Only JPEG or PNG photos are accepted.');

    const storageKey = `kyc/${userId}/${randomUUID()}.${detected.ext}`;
    await this.storage.save(storageKey, file.buffer);

    const previous = await this.prisma.kycDocument.findUnique({ where: { userId_type: { userId, type } } });
    const data = {
      contentType: detected.mime,
      sizeBytes: file.size,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
      storageKey,
    };
    let saved;
    try {
      saved = await this.prisma.kycDocument.upsert({
        where: { userId_type: { userId, type } },
        update: data,
        create: { userId, type, ...data },
      });
    } catch (e) {
      await this.storage.remove(storageKey).catch(() => undefined); // do not leave an orphan file
      throw e;
    }
    if (previous) await this.storage.remove(previous.storageKey).catch(() => undefined);
    return this.presentDocument(saved);
  }

  async listMine(userId: string) {
    const docs = await this.prisma.kycDocument.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
    return docs.map((d) => this.presentDocument(d));
  }

  async listForAdmin(userId: string) {
    return this.listMine(userId);
  }

  /** Reviewer opens a photo. Every view is written to the audit log. */
  async fileForAdmin(docId: string, adminId: string) {
    const doc = await this.prisma.kycDocument.findUnique({ where: { id: docId } });
    if (!doc) throw new NotFoundException('Document not found.');
    const buffer = await this.storage.read(doc.storageKey);
    await this.audit.log({ actorId: adminId, action: 'KYC_DOCUMENT_VIEWED', entityType: 'KycDocument', entityId: doc.id, metadata: { userId: doc.userId, type: doc.type } });
    return { buffer, contentType: doc.contentType };
  }

  private presentDocument(d: { id: string; type: string; contentType: string; sizeBytes: number; createdAt: Date }) {
    return { id: d.id, type: d.type, contentType: d.contentType, sizeBytes: d.sizeBytes, uploadedAt: d.createdAt };
  }

  private async assertDocumentsComplete(userId: string, idType: string): Promise<void> {
    if (!(await this.settings.getBool('kyc.documents_required'))) return;
    const have = new Set((await this.prisma.kycDocument.findMany({ where: { userId }, select: { type: true } })).map((d) => d.type));
    const need = KYC_DOCUMENT_TYPES.filter((t) => t !== 'ID_BACK' || idType !== 'PASSPORT');
    const missing = need.filter((t) => !have.has(t));
    if (missing.length > 0) {
      throw new DomainError('KYC_DOCUMENTS_REQUIRED', `Please upload: ${missing.map((t) => LABELS[t]).join(', ')}.`);
    }
  }

  async submit(userId: string, dto: SubmitKycDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.kycStatus === 'APPROVED') throw new BadRequestException('KYC is already approved.');
    await this.assertDocumentsComplete(userId, dto.idType);
    const data = {
      fullName: dto.fullName.trim(),
      dateOfBirth: dto.dateOfBirth,
      idType: dto.idType,
      idNumber: dto.idNumber.trim(),
      status: 'PENDING' as const,
      rejectionReason: null,
      submittedAt: new Date(),
      reviewedAt: null,
      reviewedById: null,
    };
    await this.prisma.$transaction([
      this.prisma.kycRecord.upsert({ where: { userId }, update: data, create: { userId, ...data } }),
      this.prisma.user.update({ where: { id: userId }, data: { kycStatus: 'PENDING' } }),
    ]);
    return { status: 'PENDING', message: 'KYC submitted for review.' };
  }

  async mine(userId: string) {
    const record = await this.prisma.kycRecord.findUnique({ where: { userId } });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return record
      ? {
          status: record.status,
          rejectionReason: record.rejectionReason,
          submittedAt: record.submittedAt,
          reviewedAt: record.reviewedAt,
        }
      : { status: user.kycStatus };
  }

  async review(userId: string, adminId: string, approve: boolean, reason?: string) {
    const record = await this.prisma.kycRecord.findUnique({ where: { userId } });
    if (!record) throw new NotFoundException('No KYC submission for this user.');
    if (approve && record.status === 'APPROVED') {
      throw new BadRequestException('KYC application is already approved.');
    }
    if (!approve && (!reason || reason.trim().length < 3)) {
      throw new BadRequestException('A rejection reason of at least 3 characters is required.');
    }
    const status = approve ? 'APPROVED' : 'REJECTED';
    const trimmedReason = approve ? null : reason?.trim() ?? null;
    await this.prisma.$transaction([
      this.prisma.kycRecord.update({
        where: { userId },
        data: { status, rejectionReason: trimmedReason, reviewedAt: new Date(), reviewedById: adminId },
      }),
      this.prisma.user.update({ where: { id: userId }, data: { kycStatus: status } }),
    ]);
    await this.audit.log({
      actorId: adminId,
      action: approve ? 'KYC_APPROVED' : 'KYC_REJECTED',
      entityType: 'User',
      entityId: userId,
      metadata: trimmedReason ? { reason: trimmedReason } : undefined,
    });
    return { userId, status };
  }
}
