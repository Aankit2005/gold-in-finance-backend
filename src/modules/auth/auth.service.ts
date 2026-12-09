import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { User } from '@prisma/client';
import { compare, hash } from 'bcryptjs';
import { randomBytes, randomInt, randomUUID } from 'crypto';
import { safeEqual, sha256Hex } from '../../common/utils/crypto.util';
import { classifyIdentifier, normalizePhone } from '../../common/utils/identifier';
import { isUniqueViolation } from '../../common/utils/prisma-errors';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { WalletService } from '../wallet/wallet.service';
import { LoginDto, RegisterDto, ResetPasswordDto, VerifyOtpDto } from './dto/auth.dto';
import { OtpSender } from './otp-sender';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;

interface ClientContext {
  userAgent?: string;
  ip?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly wallet: WalletService,
    private readonly audit: AuditService,
    private readonly otpSender: OtpSender,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase().trim();
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw new BadRequestException('Enter a valid phone number, for example 9812345678 or +9779812345678.');
    }
    const duplicate = new ConflictException('An account with this email or phone number already exists.');
    if (await this.prisma.user.findFirst({ where: { OR: [{ email }, { phone }] } })) throw duplicate;

    const passwordHash = await hash(dto.password, 12);
    let user: User;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: { email, phone, passwordHash, fullName: dto.fullName.trim() },
        });
        await this.wallet.createForUser(tx, created.id);
        return created;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw duplicate; // two sign-ups at the same instant
      throw e;
    }
    const demoOtp = await this.issueOtp(user);
    return {
      message: 'Account created. Enter the verification code we sent you.',
      ...this.demoOtpField(demoOtp),
    };
  }

  async resendOtp(identifier: string) {
    const user = await this.findByIdentifier(identifier);
    let demoOtp: string | undefined;
    if (user && user.status === 'PENDING_VERIFICATION') demoOtp = await this.issueOtp(user);
    // Same response whether or not the account exists.
    return { message: 'If the account exists and needs verification, a new code was sent.', ...this.demoOtpField(demoOtp) };
  }

  async verifyOtp(dto: VerifyOtpDto) {
    const user = await this.findByIdentifier(dto.identifier);
    const invalid = new UnauthorizedException('Invalid or expired code.');
    if (!user) throw invalid;
    const otp = await this.prisma.otpCode.findFirst({
      where: { userId: user.id, purpose: 'VERIFY', consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) throw invalid;
    if (!safeEqual(otp.codeHash, this.hashOtp(user.id, dto.code))) {
      await this.prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      throw invalid;
    }
    await this.prisma.$transaction([
      this.prisma.otpCode.update({ where: { id: otp.id }, data: { consumedAt: new Date() } }),
      this.prisma.user.update({
        where: { id: user.id },
        data: user.status === 'PENDING_VERIFICATION' ? { status: 'ACTIVE' } : {},
      }),
    ]);
    return { message: 'Account verified. You can now log in.' };
  }

  async login(dto: LoginDto, ctx: ClientContext) {
    const generic = new UnauthorizedException('Invalid phone/email or password.');
    const user = await this.findByIdentifier(dto.identifier);
    if (!user) throw generic;
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new ForbiddenException('Too many failed attempts. Try again later.');
    }
    if (!(await compare(dto.password, user.passwordHash))) {
      const attempts = user.failedLoginAttempts + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data:
          attempts >= MAX_FAILED_LOGINS
            ? { failedLoginAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) }
            : { failedLoginAttempts: attempts },
      });
      throw generic;
    }
    if (user.status === 'PENDING_VERIFICATION') throw new ForbiddenException('Verify your account with the code we sent you.');
    if (user.status === 'SUSPENDED') throw new ForbiddenException('This account is suspended.');

    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lockedUntil: null } });
    await this.audit.log({ actorId: user.id, action: 'LOGIN', entityType: 'User', entityId: user.id, ip: ctx.ip });
    return this.issueTokens(user, randomUUID(), ctx);
  }

  /** Refresh-token rotation with reuse detection: replaying an old token revokes the whole session family. */
  async refresh(rawToken: string, ctx: ClientContext) {
    const tokenHash = sha256Hex(rawToken);
    const token = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!token) throw new UnauthorizedException();
    if (token.revokedAt) {
      await this.prisma.refreshToken.updateMany({
        where: { familyId: token.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException();
    }
    if (token.expiresAt <= new Date()) throw new UnauthorizedException();
    const user = await this.prisma.user.findUnique({ where: { id: token.userId } });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException();

    const claimed = await this.prisma.refreshToken.updateMany({
      where: { id: token.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count !== 1) throw new UnauthorizedException();
    const next = await this.issueTokens(user, token.familyId, ctx);
    await this.prisma.refreshToken.update({
      where: { id: token.id },
      data: { replacedById: (await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256Hex(next.refreshToken) } }))?.id },
    });
    return next;
  }

  /** Always answers the same way, so it cannot be used to discover which numbers have accounts. */
  async forgotPassword(identifier: string) {
    const user = await this.findByIdentifier(identifier);
    let demoOtp: string | undefined;
    if (user && user.status === 'ACTIVE') demoOtp = await this.issueOtp(user, 'RESET');
    return { message: 'If the account exists, a reset code has been sent.', ...this.demoOtpField(demoOtp) };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const invalid = new UnauthorizedException('Invalid or expired code.');
    const user = await this.findByIdentifier(dto.identifier);
    if (!user || user.status !== 'ACTIVE') throw invalid;
    const otp = await this.prisma.otpCode.findFirst({
      where: { userId: user.id, purpose: 'RESET', consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) throw invalid;
    if (!safeEqual(otp.codeHash, this.hashOtp(user.id, dto.code))) {
      await this.prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      throw invalid;
    }
    const passwordHash = await hash(dto.newPassword, 12);
    await this.prisma.$transaction([
      this.prisma.otpCode.update({ where: { id: otp.id }, data: { consumedAt: new Date() } }),
      this.prisma.user.update({ where: { id: user.id }, data: { passwordHash, failedLoginAttempts: 0, lockedUntil: null } }),
      // Sign the person out everywhere: anyone holding an old session loses access.
      this.prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.audit.log({ actorId: user.id, action: 'PASSWORD_RESET', entityType: 'User', entityId: user.id });
    return { message: 'Password changed. Please log in with your new password.' };
  }

  async logout(rawToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256Hex(rawToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { message: 'Logged out.' };
  }

  // ---------- helpers ----------

  /** Finds an account by phone number or email, whichever the person typed. */
  private async findByIdentifier(identifier: string): Promise<User | null> {
    const id = classifyIdentifier(identifier);
    if (!id) return null;
    return this.prisma.user.findUnique({ where: id.type === 'email' ? { email: id.value } : { phone: id.value } });
  }

  private async issueTokens(user: User, familyId: string, ctx: ClientContext) {
    const ttlMinutes = this.config.get<number>('JWT_ACCESS_TTL_MINUTES', 15);
    const refreshDays = this.config.get<number>('REFRESH_TOKEN_TTL_DAYS', 30);
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role }, { expiresIn: ttlMinutes * 60 });
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256Hex(refreshToken),
        familyId,
        expiresAt: new Date(Date.now() + refreshDays * 86_400_000),
        userAgent: ctx.userAgent?.slice(0, 300) ?? null,
        ip: ctx.ip ?? null,
      },
    });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresInSeconds: ttlMinutes * 60 };
  }

  private hashOtp(userId: string, code: string): string {
    return sha256Hex(`${userId}:${code}`);
  }

  private async issueOtp(user: User, purpose: 'VERIFY' | 'RESET' = 'VERIFY'): Promise<string> {
    const code = randomInt(100000, 1000000).toString();
    await this.prisma.otpCode.deleteMany({ where: { userId: user.id, purpose, consumedAt: null } });
    await this.prisma.otpCode.create({
      data: {
        userId: user.id,
        codeHash: this.hashOtp(user.id, code),
        purpose,
        expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60_000),
      },
    });
    await this.otpSender.send(user.phone, code);
    return code;
  }

  /** In DEMO mode the code is returned so the flow can be tested without SMS. Never in LIVE. */
  private demoOtpField(code?: string) {
    return this.config.get('APP_MODE') === 'DEMO' && code ? { demoOtp: code, demoNote: 'DEMO MODE: OTP shown for testing only.' } : {};
  }
}
