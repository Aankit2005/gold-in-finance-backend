import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { FileStorage } from './file-storage';
import { KycService } from './kyc.service';

describe('KYC Verification Workflow', () => {
  let kycService: KycService;
  let prisma: any;
  let audit: any;
  let settings: any;
  let storage: any;

  const mockAdminId = 'admin-user-uuid-1';
  const mockCustomerId = 'customer-user-uuid-1';
  const mockDocId = 'doc-uuid-1';

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
      },
      kycRecord: {
        findUnique: jest.fn(),
        update: jest.fn(),
        upsert: jest.fn(),
      },
      kycDocument: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        upsert: jest.fn(),
      },
      $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
    };

    audit = {
      log: jest.fn().mockResolvedValue({ id: 'audit-log-1' }),
    };

    settings = {
      getBool: jest.fn().mockResolvedValue(true),
    };

    storage = {
      save: jest.fn().mockResolvedValue(undefined),
      read: jest.fn().mockResolvedValue(Buffer.from('sample-image-data')),
      remove: jest.fn().mockResolvedValue(undefined),
    };

    kycService = new KycService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      settings as unknown as SettingsService,
      storage as unknown as FileStorage,
    );
  });

  describe('KYC Approval Workflow', () => {
    it('approves a pending KYC application and creates an audit entry', async () => {
      prisma.kycRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        userId: mockCustomerId,
        status: 'PENDING',
        rejectionReason: null,
      });

      const result = await kycService.review(mockCustomerId, mockAdminId, true);

      expect(result).toEqual({ userId: mockCustomerId, status: 'APPROVED' });
      expect(prisma.kycRecord.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockCustomerId },
          data: expect.objectContaining({
            status: 'APPROVED',
            rejectionReason: null,
            reviewedById: mockAdminId,
            reviewedAt: expect.any(Date),
          }),
        }),
      );
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockCustomerId },
          data: { kycStatus: 'APPROVED' },
        }),
      );
      expect(audit.log).toHaveBeenCalledWith({
        actorId: mockAdminId,
        action: 'KYC_APPROVED',
        entityType: 'User',
        entityId: mockCustomerId,
        metadata: undefined,
      });
    });

    it('rejects repeated approval if application is already approved', async () => {
      prisma.kycRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        userId: mockCustomerId,
        status: 'APPROVED',
        rejectionReason: null,
      });

      await expect(kycService.review(mockCustomerId, mockAdminId, true)).rejects.toThrow(
        BadRequestException,
      );
      await expect(kycService.review(mockCustomerId, mockAdminId, true)).rejects.toThrow(
        'KYC application is already approved.',
      );
    });

    it('throws NotFoundException if user has no KYC record', async () => {
      prisma.kycRecord.findUnique.mockResolvedValue(null);

      await expect(kycService.review(mockCustomerId, mockAdminId, true)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('KYC Rejection Workflow with Mandatory Comments', () => {
    it('rejects a KYC application when a valid reason is provided and logs audit entry', async () => {
      prisma.kycRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        userId: mockCustomerId,
        status: 'PENDING',
        rejectionReason: null,
      });

      const reason = 'Identity document image is blurry and text is unreadable.';
      const result = await kycService.review(mockCustomerId, mockAdminId, false, reason);

      expect(result).toEqual({ userId: mockCustomerId, status: 'REJECTED' });
      expect(prisma.kycRecord.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: mockCustomerId },
          data: expect.objectContaining({
            status: 'REJECTED',
            rejectionReason: reason,
            reviewedById: mockAdminId,
            reviewedAt: expect.any(Date),
          }),
        }),
      );
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockCustomerId },
          data: { kycStatus: 'REJECTED' },
        }),
      );
      expect(audit.log).toHaveBeenCalledWith({
        actorId: mockAdminId,
        action: 'KYC_REJECTED',
        entityType: 'User',
        entityId: mockCustomerId,
        metadata: { reason },
      });
    });

    it('rejects rejection attempt without comments (empty string or undefined)', async () => {
      prisma.kycRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        userId: mockCustomerId,
        status: 'PENDING',
      });

      await expect(kycService.review(mockCustomerId, mockAdminId, false, '')).rejects.toThrow(
        BadRequestException,
      );
      await expect(kycService.review(mockCustomerId, mockAdminId, false, '   ')).rejects.toThrow(
        'A rejection reason of at least 3 characters is required.',
      );
      await expect(kycService.review(mockCustomerId, mockAdminId, false, undefined)).rejects.toThrow(
        BadRequestException,
      );
      await expect(kycService.review(mockCustomerId, mockAdminId, false, 'ab')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('Authorization & Role Guard Verification', () => {
    it('blocks CUSTOMER role from accessing admin KYC endpoints', () => {
      const reflector = new Reflector();
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['ADMIN', 'SUPER_ADMIN']);
      const rolesGuard = new RolesGuard(reflector);

      const mockExecutionContext = {
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: mockCustomerId, role: 'CUSTOMER' },
          }),
        }),
      } as any;

      expect(() => rolesGuard.canActivate(mockExecutionContext)).toThrow(ForbiddenException);
      expect(() => rolesGuard.canActivate(mockExecutionContext)).toThrow('Insufficient permissions.');
    });

    it('allows ADMIN and SUPER_ADMIN roles to access admin KYC endpoints', () => {
      const reflector = new Reflector();
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['ADMIN', 'SUPER_ADMIN']);
      const rolesGuard = new RolesGuard(reflector);

      const adminContext = {
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: mockAdminId, role: 'ADMIN' },
          }),
        }),
      } as any;

      const superAdminContext = {
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: 'super-admin-id', role: 'SUPER_ADMIN' },
          }),
        }),
      } as any;

      expect(rolesGuard.canActivate(adminContext)).toBe(true);
      expect(rolesGuard.canActivate(superAdminContext)).toBe(true);
    });
  });

  describe('Customer Data Isolation & Rejection Feedback', () => {
    it('returns customer rejection reason and reviewed timestamp for own account only', async () => {
      const mockSubmittedAt = new Date('2026-11-20T10:00:00Z');
      const mockReviewedAt = new Date('2026-11-21T14:30:00Z');
      const rejectionReason = 'Document edges are cropped out. Please provide a full photo.';

      prisma.kycRecord.findUnique.mockResolvedValue({
        userId: mockCustomerId,
        status: 'REJECTED',
        rejectionReason,
        submittedAt: mockSubmittedAt,
        reviewedAt: mockReviewedAt,
      });

      prisma.user.findUniqueOrThrow.mockResolvedValue({
        id: mockCustomerId,
        kycStatus: 'REJECTED',
      });

      const feedback = await kycService.mine(mockCustomerId);

      expect(prisma.kycRecord.findUnique).toHaveBeenCalledWith({ where: { userId: mockCustomerId } });
      expect(feedback).toEqual({
        status: 'REJECTED',
        rejectionReason,
        submittedAt: mockSubmittedAt,
        reviewedAt: mockReviewedAt,
      });
    });
  });

  describe('Secure Document Retrieval & Audit Logging', () => {
    it('retrieves ID_FRONT document, streams image buffer, and records audit log', async () => {
      prisma.kycDocument.findUnique.mockResolvedValue({
        id: mockDocId,
        userId: mockCustomerId,
        type: 'ID_FRONT',
        contentType: 'image/jpeg',
        storageKey: 'kyc/customer-1/front.jpg',
      });

      const fileData = await kycService.fileForAdmin(mockDocId, mockAdminId);

      expect(storage.read).toHaveBeenCalledWith('kyc/customer-1/front.jpg');
      expect(fileData).toEqual({
        buffer: expect.any(Buffer),
        contentType: 'image/jpeg',
      });
      expect(audit.log).toHaveBeenCalledWith({
        actorId: mockAdminId,
        action: 'KYC_DOCUMENT_VIEWED',
        entityType: 'KycDocument',
        entityId: mockDocId,
        metadata: { userId: mockCustomerId, type: 'ID_FRONT' },
      });
    });

    it('retrieves ID_BACK and SELFIE documents with audit logs', async () => {
      const docTypes = ['ID_BACK', 'SELFIE'];
      for (const type of docTypes) {
        prisma.kycDocument.findUnique.mockResolvedValue({
          id: `doc-${type}`,
          userId: mockCustomerId,
          type,
          contentType: 'image/jpeg',
          storageKey: `kyc/customer-1/${type.toLowerCase()}.jpg`,
        });

        const fileData = await kycService.fileForAdmin(`doc-${type}`, mockAdminId);
        expect(fileData.contentType).toBe('image/jpeg');
        expect(audit.log).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'KYC_DOCUMENT_VIEWED',
            metadata: { userId: mockCustomerId, type },
          }),
        );
      }
    });

    it('throws NotFoundException when document does not exist', async () => {
      prisma.kycDocument.findUnique.mockResolvedValue(null);

      await expect(kycService.fileForAdmin('non-existent-doc', mockAdminId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
