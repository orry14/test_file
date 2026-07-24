import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import { UsersService } from '../users/users.service.js';
import type { JwtPayload } from '../../common/types/auth.types.js';
import type { User } from '../users/users.types.js';
import { OtpStore } from './otp.store.js';

const MAX_OTP_ATTEMPTS = 5;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly users: UsersService,
    private readonly mail: MailService,
    private readonly jwt: JwtService,
    private readonly otps: OtpStore,
  ) {}

  /**
   * Step 1 — signup. Validates the email domain against the whitelist, creates a
   * pending user record if new, and dispatches an OTP. Idempotent for repeated
   * signups with the same email (new OTP overwrites the previous one).
   */
  async signup(email: string): Promise<{ message: string; expiresInSeconds: number }> {
    this.assertDomainAllowed(email);
    await this.users.ensureUser(email);
    return this.issueOtp(email);
  }

  /**
   * Step 2 (resend) — request a fresh OTP for an existing account. We do NOT
   * reveal whether the email exists, to avoid leaking account enumeration.
   */
  async requestOtp(email: string): Promise<{ message: string; expiresInSeconds: number }> {
    this.assertDomainAllowed(email);
    const user = await this.users.findByEmail(email);
    if (!user) {
      // Same response as the happy path — don't leak which emails are registered.
      return {
        message: 'If an account exists, an OTP has been sent.',
        expiresInSeconds: this.cfg.auth.otpTtlSeconds,
      };
    }
    return this.issueOtp(email);
  }

  /**
   * Step 3 — verify OTP, issue JWT. Marks the user `active` on first
   * successful verification. Consumes the OTP regardless of outcome past the
   * attempt limit.
   */
  async verifyOtp(
    email: string,
    otp: string,
  ): Promise<{ accessToken: string; tokenType: 'Bearer'; user: User }> {
    const rec = await this.otps.get(email);
    if (!rec) throw new UnauthorizedException('OTP expired or never issued');

    const attempts = await this.otps.incrementAttempts(email);
    if (attempts > MAX_OTP_ATTEMPTS) {
      await this.otps.delete(email);
      throw new UnauthorizedException('Too many attempts — request a new OTP');
    }

    if (!this.constantTimeMatch(this.hash(otp), rec.hash)) {
      throw new UnauthorizedException('Invalid OTP');
    }

    await this.otps.delete(email);
    const user = await this.users.findByEmail(email);
    if (!user) throw new UnauthorizedException('Account not found');
    // A deactivated user must not be able to log themselves back in — only an
    // admin can reactivate them. Refuse here (the OTP is already consumed).
    if (user.status === 'deactivated') {
      throw new UnauthorizedException('Your account has been deactivated. Contact an admin.');
    }
    const active = await this.users.markActive(user.id);

    const payload: JwtPayload = { sub: active.id, email: active.email };
    const accessToken = await this.jwt.signAsync(payload);
    // Return the user alongside the token so the client can render the role +
    // profile immediately without a follow-up GET /api/me round-trip.
    return { accessToken, tokenType: 'Bearer', user: active };
  }

  private async issueOtp(email: string): Promise<{ message: string; expiresInSeconds: number }> {
    const otp = this.generateOtp(this.cfg.auth.otpLength);
    const ttl = this.cfg.auth.otpTtlSeconds;
    await this.otps.set(email, this.hash(otp), ttl);
    await this.mail.sendOtp({ to: email, otp, expiresInSeconds: ttl });
    return { message: 'OTP sent', expiresInSeconds: ttl };
  }

  private assertDomainAllowed(email: string): void {
    const allowed = this.cfg.auth.allowedEmailDomains.map((d) => d.toLowerCase());
    if (allowed.length === 0) {
      // Empty list = closed. Force operators to opt in explicitly.
      throw new ForbiddenException('No email domains are currently whitelisted');
    }
    const domain = email.split('@')[1]?.toLowerCase();
    if (!domain) throw new BadRequestException('Invalid email');
    if (!allowed.includes(domain)) {
      throw new ForbiddenException(`Email domain "${domain}" is not whitelisted`);
    }
  }

  private generateOtp(length: number): string {
    const max = 10 ** length;
    return randomInt(0, max).toString().padStart(length, '0');
  }

  private hash(otp: string): string {
    return createHash('sha256').update(otp).digest('hex');
  }

  /**
   * Constant-time string comparison. SHA-256 hex is always 64 chars, but we
   * defensively short-circuit on length mismatch since `timingSafeEqual`
   * throws when the buffers differ in size.
   */
  private constantTimeMatch(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  }
}
