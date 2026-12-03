import { Test, TestingModule } from '@nestjs/testing';
import {
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import * as bcrypt from 'bcrypt';

const mockAuthenticator = {
  generateSecret: () => 'JBSWY3DPEHPK3PXP',
  keyuri: (email: string) => `otpauth://totp/GastroWise:${email}`,
  verify: ({ token, secret }: { token: string; secret: string }) =>
    token === `TOTP_${secret.slice(0, 6)}`,
};

jest.mock('otplib', () => ({
  authenticator: mockAuthenticator,
}));

import { AuthController } from './auth.controller';
import { AuthModule } from './auth.module';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import {
  AUTH_RATE_LIMIT_KEY,
  AuthRateLimitGuard,
  AuthRateLimitOptions,
} from './guards/auth-rate-limit.guard';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  hashResetOtp,
  isEncryptedTotpSecret,
  parseAuthEncryptionKey,
  verifyResetOtp,
} from './auth-crypto.util';
import { UsersService } from '../users/users.service';
import { CoreApiClient } from '../../../planning-service/src/acl/core-api.client';
import { JwtStrategy as PlanningJwtStrategy } from '../../../planning-service/src/auth/jwt.strategy';

const sentOtps: string[] = [];

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn().mockImplementation((mail: { html?: string }) => {
      const match = String(mail?.html || '').match(/<h1[^>]*>(\d{6})<\/h1>/);
      if (match) sentOtps.push(match[1]);
      return Promise.resolve({ messageId: 'mock-msg-id' });
    }),
  })),
  createTestAccount: jest.fn().mockResolvedValue({
    user: 'ethereal-user',
    pass: 'ethereal-pass',
  }),
}));

interface MockUserRecord {
  _id: string;
  username: string;
  email: string;
  password: string;
  role: string;
  status: string;
  hashedRefreshToken: string | null;
  resetOtp: string | null;
  resetOtpExpiresAt: Date | null;
  twoFactorSecret?: string | null;
  isTwoFactorEnabled?: boolean;
  toObject: () => Record<string, unknown>;
}

describe('Phase 2.1 Backend Authentication Security Hardening (H-1 to H-4)', () => {
  const JWT_SECRET = 'phase21_jwt_secret_key_32_characters_min';
  const JWT_REFRESH_SECRET = 'phase21_refresh_secret_key_32_chars_min';
  const AUTH_ENCRYPTION_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const usersStore = new Map<string, MockUserRecord>();

  const makeUser = (partial: Partial<MockUserRecord>): MockUserRecord => {
    const id = partial._id ?? `user_${usersStore.size + 1}`;
    const record: MockUserRecord = {
      _id: id,
      username: partial.username ?? `user_${id}`,
      email: partial.email ?? `${id}@gastrowise.test`,
      password: partial.password ?? '',
      role: partial.role ?? 'user',
      status: partial.status ?? 'active',
      hashedRefreshToken: partial.hashedRefreshToken ?? null,
      resetOtp: partial.resetOtp ?? null,
      resetOtpExpiresAt: partial.resetOtpExpiresAt ?? null,
      twoFactorSecret: partial.twoFactorSecret ?? null,
      isTwoFactorEnabled: partial.isTwoFactorEnabled ?? false,
      toObject: () => ({ ...record }),
    };
    return record;
  };

  const mockUsersService = {
    create: jest.fn(async (dto: Partial<MockUserRecord>) => {
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(
        dto.password || 'Pass123!',
        salt,
      );
      const user = makeUser({ ...dto, password: hashedPassword });
      usersStore.set(user._id, user);
      return user;
    }),
    findOneByEmail: jest.fn((email: string) => {
      for (const u of usersStore.values()) {
        if (u.email === email) return Promise.resolve(u);
      }
      const err = new Error('Not found') as Error & { status: number };
      err.status = 404;
      return Promise.reject(err);
    }),
    findOne: jest.fn((id: string) => {
      const u = usersStore.get(id);
      if (!u) return Promise.reject(new Error('Not found'));
      return Promise.resolve(u);
    }),
    updateRefreshToken: jest.fn(
      (id: string, hashedRefreshToken: string | null) => {
        const u = usersStore.get(id);
        if (!u) return Promise.resolve(null);
        u.hashedRefreshToken = hashedRefreshToken;
        return Promise.resolve(u);
      },
    ),
    update: jest.fn((id: string, patch: Partial<MockUserRecord>) => {
      const u = usersStore.get(id);
      if (!u) return Promise.reject(new Error('Not found'));
      Object.assign(u, patch);
      return Promise.resolve(u);
    }),
    consumeResetOtpAndUpdatePassword: jest.fn(
      (
        id: string,
        expectedStoredOtp: string,
        hashedPassword: string,
        now: Date = new Date(),
      ) => {
        const u = usersStore.get(id);
        if (
          !u ||
          u.status !== 'active' ||
          u.resetOtp !== expectedStoredOtp ||
          !u.resetOtpExpiresAt ||
          u.resetOtpExpiresAt.getTime() <= now.getTime()
        ) {
          return Promise.resolve(null);
        }
        u.password = hashedPassword;
        u.resetOtp = null;
        u.resetOtpExpiresAt = null;
        u.hashedRefreshToken = null;
        return Promise.resolve(u);
      },
    ),
    recordFailedResetOtpAttempt: jest.fn().mockResolvedValue(null),
  };

  const mockConfigService = {
    get: jest.fn((key: string) => {
      if (key === 'JWT_SECRET') return JWT_SECRET;
      if (key === 'JWT_REFRESH_SECRET') return JWT_REFRESH_SECRET;
      if (key === 'AUTH_ENCRYPTION_KEY') return AUTH_ENCRYPTION_KEY;
      return undefined;
    }),
  };

  let authService: AuthService;
  let coreJwtStrategy: JwtStrategy;
  let jwtService: JwtService;

  beforeEach(async () => {
    usersStore.clear();
    sentOtps.length = 0;
    jest.clearAllMocks();

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        JwtModule.register({}),
      ],
      controllers: [AuthController],
      providers: [
        AuthService,
        JwtStrategy,
        AuthRateLimitGuard,
        { provide: UsersService, useValue: mockUsersService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    authService = moduleRef.get(AuthService);
    coreJwtStrategy = moduleRef.get(JwtStrategy);
    jwtService = moduleRef.get(JwtService);
  });

  interface AuthResult {
    accessToken: string;
    refreshToken: string;
    user: { id: string };
  }

  describe('H-1: Immediate Banned Account Rejection on Core & Planning JWT Validation', () => {
    it('rejects a previously issued valid JWT on Core & Planning immediately after account ban', async () => {
      const reg = (await authService.register({
        username: 'ban_victim',
        email: 'ban_victim@gastrowise.test',
        password: 'Password123!',
      })) as unknown as AuthResult;
      const decoded = jwtService.decode<{
        sub: string;
        email: string;
        role: string;
      }>(reg.accessToken);

      const planningCoreClient = {
        getUserAuthStatus: jest.fn((userId: string) => {
          const u = usersStore.get(userId);
          if (!u) return Promise.reject(new Error('Not found'));
          return Promise.resolve({
            userId: u._id,
            status: u.status,
            role: u.role,
          });
        }),
      } as unknown as CoreApiClient;

      const planningJwtStrategy = new PlanningJwtStrategy(
        mockConfigService as unknown as ConfigService,
        planningCoreClient,
      );

      // Active user passes both Core & Planning JWT strategies
      await expect(coreJwtStrategy.validate(decoded)).resolves.toMatchObject({
        sub: decoded.sub,
        status: 'active',
      });
      await expect(
        planningJwtStrategy.validate(decoded),
      ).resolves.toMatchObject({
        sub: decoded.sub,
        status: 'active',
      });

      // Ban the user without waiting for JWT expiration
      const stored = usersStore.get(decoded.sub)!;
      stored.status = 'banned';

      await expect(coreJwtStrategy.validate(decoded)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(planningJwtStrategy.validate(decoded)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('H-2: Refresh Token Revocation on Password Reset (OTP & 2FA)', () => {
    it('revokes hashedRefreshToken on OTP resetPassword so old refresh tokens fail', async () => {
      const reg = (await authService.register({
        username: 'otp_revoke_user',
        email: 'otp_revoke@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const userId = reg.user.id;
      const oldRefreshToken = reg.refreshToken;
      expect(usersStore.get(userId)?.hashedRefreshToken).toBeTruthy();

      await authService.forgotPassword('otp_revoke@gastrowise.test');
      const otp = sentOtps[sentOtps.length - 1];

      await authService.resetPassword(
        'otp_revoke@gastrowise.test',
        otp,
        'NewPassword123!',
      );

      expect(usersStore.get(userId)?.hashedRefreshToken).toBeNull();
      await expect(
        authService.refresh(userId, oldRefreshToken),
      ).rejects.toThrow(ForbiddenException);
    });

    it('revokes hashedRefreshToken on 2FA resetPasswordWith2FA so old refresh tokens fail', async () => {
      const reg = (await authService.register({
        username: 'totp_revoke_user',
        email: 'totp_revoke@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const userId = reg.user.id;
      const oldRefreshToken = reg.refreshToken;

      const generated = (await authService.generate2FA(userId)) as {
        secret: string;
        qrCodeUrl: string;
      };
      const validCode = `TOTP_${generated.secret.slice(0, 6)}`;
      await authService.enable2FA(userId, validCode);

      const resetCode = `TOTP_${generated.secret.slice(0, 6)}`;
      await authService.resetPasswordWith2FA(
        'totp_revoke@gastrowise.test',
        resetCode,
        'NewPassword456!',
      );

      expect(usersStore.get(userId)?.hashedRefreshToken).toBeNull();
      await expect(
        authService.refresh(userId, oldRefreshToken),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('H-3: Authentication Rate Limiting (429 Too Many Requests & Window Reset)', () => {
    it('allows requests within limit, throws 429 with Retry-After when exceeded, and resets after window', () => {
      let nowMs = 1_700_000_000_000;
      const reflector = new Reflector();
      const guard = new AuthRateLimitGuard(reflector, () => nowMs);

      const makeContext = (ip: string, email: string) => {
        const headers: Record<string, string> = {};
        const handler = () => 'resetPassword';
        Reflect.defineMetadata(
          AUTH_RATE_LIMIT_KEY,
          {
            limit: 3,
            windowMs: 60_000,
            keyByEmail: true,
          } as AuthRateLimitOptions,
          handler,
        );
        return {
          headers,
          ctx: {
            getHandler: () => handler,
            getClass: () => AuthController,
            switchToHttp: () => ({
              getRequest: () => ({
                ip,
                method: 'POST',
                route: { path: '/auth/reset-password' },
                body: { email },
              }),
              getResponse: () => ({
                setHeader: (name: string, val: string) => {
                  headers[name] = val;
                },
              }),
            }),
          } as unknown as ExecutionContext,
        };
      };

      // 3 allowed requests
      for (let i = 0; i < 3; i++) {
        const { ctx } = makeContext('10.0.0.1', 'victim@gastrowise.test');
        expect(guard.canActivate(ctx)).toBe(true);
      }

      // 4th request exceeds limit -> 429 + Retry-After header
      const blocked = makeContext('10.0.0.1', 'victim@gastrowise.test');
      try {
        guard.canActivate(blocked.ctx);
        throw new Error('Expected HttpException 429');
      } catch (err) {
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(
          HttpStatus.TOO_MANY_REQUESTS,
        );
        expect(blocked.headers['Retry-After']).toBe('60');
      }

      // Distributed IP targeting the same email is also blocked by per-account bucket
      const sameAccountOtherIp = makeContext(
        '10.0.0.2',
        'VICTIM@gastrowise.test',
      );
      expect(() => guard.canActivate(sameAccountOtherIp.ctx)).toThrow(
        HttpException,
      );

      // Advance past window -> counter resets cleanly
      nowMs += 60_001;
      const afterReset = makeContext('10.0.0.1', 'victim@gastrowise.test');
      expect(guard.canActivate(afterReset.ctx)).toBe(true);
    });

    it('attaches AuthRateLimit metadata to sensitive AuthController endpoints with stricter OTP/TOTP limits', () => {
      const reflector = new Reflector();
      const getMethod = (name: keyof AuthController) =>
        Object.getOwnPropertyDescriptor(AuthController.prototype, name)
          ?.value as (...args: never[]) => unknown;
      const loginLimit = reflector.get<AuthRateLimitOptions>(
        AUTH_RATE_LIMIT_KEY,
        getMethod('login'),
      );
      const resetLimit = reflector.get<AuthRateLimitOptions>(
        AUTH_RATE_LIMIT_KEY,
        getMethod('resetPassword'),
      );
      const enable2faLimit = reflector.get<AuthRateLimitOptions>(
        AUTH_RATE_LIMIT_KEY,
        getMethod('enable2FA'),
      );
      const reset2faLimit = reflector.get<AuthRateLimitOptions>(
        AUTH_RATE_LIMIT_KEY,
        getMethod('resetPasswordWith2FA'),
      );

      expect(loginLimit.limit).toBe(10);
      expect(resetLimit.limit).toBe(5);
      expect(enable2faLimit.limit).toBe(5);
      expect(reset2faLimit.limit).toBe(5);
      expect(resetLimit.limit).toBeLessThan(loginLimit.limit);
    });
  });

  describe('H-4: OTP Hashing & AES-256-GCM 2FA Secret Encryption at Rest', () => {
    it('hashes OTP with HMAC-SHA256, verifies valid/invalid OTPs, and rejects expired OTPs', async () => {
      const digest = hashResetOtp('123456', AUTH_ENCRYPTION_KEY);
      expect(digest).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
      expect(digest).not.toContain('123456');
      expect(verifyResetOtp(digest, '123456', AUTH_ENCRYPTION_KEY)).toBe(true);
      expect(verifyResetOtp(digest, '654321', AUTH_ENCRYPTION_KEY)).toBe(false);

      const reg = (await authService.register({
        username: 'otp_hash_user',
        email: 'otp_hash@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      await authService.forgotPassword('otp_hash@gastrowise.test');
      const stored = usersStore.get(reg.user.id)!;
      const rawOtp = sentOtps[sentOtps.length - 1];
      expect(stored.resetOtp).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
      expect(stored.resetOtp).not.toBe(rawOtp);

      // Expired OTP rejected
      stored.resetOtpExpiresAt = new Date(Date.now() - 1000);
      await expect(
        authService.resetPassword(
          'otp_hash@gastrowise.test',
          rawOtp,
          'NewPass123!',
        ),
      ).rejects.toThrow(/hết hạn|không chính xác/);
    });

    it('encrypts TOTP secrets with AES-256-GCM, rejects tampered ciphertext, and fails closed on missing/invalid key', () => {
      const secret = mockAuthenticator.generateSecret();
      const encrypted = encryptTotpSecret(secret, AUTH_ENCRYPTION_KEY);
      expect(isEncryptedTotpSecret(encrypted)).toBe(true);
      expect(encrypted).not.toContain(secret);
      expect(decryptTotpSecret(encrypted, AUTH_ENCRYPTION_KEY)).toBe(secret);

      // Tamper ciphertext bytes deterministically
      const parts = encrypted.split(':');
      const cipherBuf = Buffer.from(parts[4], 'base64');
      cipherBuf[0] ^= 0xff;
      parts[4] = cipherBuf.toString('base64');
      const tampered = parts.join(':');
      expect(() => decryptTotpSecret(tampered, AUTH_ENCRYPTION_KEY)).toThrow();

      // Missing or invalid key fails closed
      expect(() => parseAuthEncryptionKey(undefined)).toThrow(
        /AUTH_ENCRYPTION_KEY/,
      );
      expect(() => parseAuthEncryptionKey('too-short')).toThrow(/32 bytes/);
      expect(() => encryptTotpSecret(secret, '')).toThrow(
        /AUTH_ENCRYPTION_KEY/,
      );
    });

    it('preserves compatibility with legacy plaintext 2FA secrets and upgrades them on use', async () => {
      const reg = (await authService.register({
        username: 'legacy_2fa',
        email: 'legacy_2fa@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const legacyPlainSecret = mockAuthenticator.generateSecret();
      const user = usersStore.get(reg.user.id)!;
      user.twoFactorSecret = legacyPlainSecret;
      user.isTwoFactorEnabled = true;

      const code = `TOTP_${legacyPlainSecret.slice(0, 6)}`;
      await authService.resetPasswordWith2FA(
        'legacy_2fa@gastrowise.test',
        code,
        'NewPassword789!',
      );

      // Upgraded to encrypted format and refresh token revoked
      expect(isEncryptedTotpSecret(user.twoFactorSecret)).toBe(true);
      expect(decryptTotpSecret(user.twoFactorSecret, AUTH_ENCRYPTION_KEY)).toBe(
        legacyPlainSecret,
      );
      expect(user.hashedRefreshToken).toBeNull();
    });
  });

  describe('PR #48 Follow-up: Atomic OTP, Independent Buckets & Key Lifecycle', () => {
    it('prevents concurrent resetPassword requests from consuming the same OTP more than once', async () => {
      const reg = (await authService.register({
        username: 'race_user',
        email: 'race@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const userId = reg.user.id;
      const oldRefreshToken = reg.refreshToken;

      await authService.forgotPassword('race@gastrowise.test');
      const otp = sentOtps[sentOtps.length - 1];

      const results = await Promise.allSettled([
        authService.resetPassword(
          'race@gastrowise.test',
          otp,
          'FirstWinner123!',
        ),
        authService.resetPassword(
          'race@gastrowise.test',
          otp,
          'SecondLoser123!',
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(usersStore.get(userId)?.resetOtp).toBeNull();
      expect(usersStore.get(userId)?.hashedRefreshToken).toBeNull();
      await expect(
        authService.refresh(userId, oldRefreshToken),
      ).rejects.toThrow(ForbiddenException);
    });

    it('issues an atomic findOneAndUpdate conditional filter in UsersService.consumeResetOtpAndUpdatePassword', async () => {
      const execMock = jest
        .fn()
        .mockResolvedValue({ _id: '507f1f77bcf86cd799439011' });
      const findOneAndUpdateMock = jest
        .fn()
        .mockReturnValue({ exec: execMock });
      const usersSvc = new UsersService(
        { findOneAndUpdate: findOneAndUpdateMock } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const now = new Date('2026-12-04T00:00:00.000Z');
      await usersSvc.consumeResetOtpAndUpdatePassword(
        '507f1f77bcf86cd799439011',
        'hmac-sha256:abc',
        'hashed_pw',
        now,
      );

      expect(findOneAndUpdateMock).toHaveBeenCalledWith(
        {
          _id: '507f1f77bcf86cd799439011',
          status: 'active',
          resetOtp: 'hmac-sha256:abc',
          resetOtpExpiresAt: { $gt: now },
          $or: [
            { resetOtpAttempts: { $lt: 5 } },
            { resetOtpAttempts: { $exists: false } },
          ],
        },
        {
          $set: {
            password: 'hashed_pw',
            resetOtp: null,
            resetOtpExpiresAt: null,
            resetOtpAttempts: 0,
            hashedRefreshToken: null,
          },
        },
        { new: true },
      );
    });

    it('supports legacy plaintext OTP verification and atomic consumption during transition', async () => {
      const reg = (await authService.register({
        username: 'legacy_otp_user',
        email: 'legacy_otp@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const user = usersStore.get(reg.user.id)!;
      user.resetOtp = '654321';
      user.resetOtpExpiresAt = new Date(Date.now() + 10 * 60_000);

      await authService.resetPassword(
        'legacy_otp@gastrowise.test',
        '654321',
        'NewPassword123!',
      );
      expect(user.resetOtp).toBeNull();
      expect(user.hashedRefreshToken).toBeNull();
    });

    it('isolates rate-limit buckets independently across IPs and email accounts', () => {
      const reflector = new Reflector();
      const guard = new AuthRateLimitGuard(reflector, () => 1_700_000_000_000);
      const makeCtx = (ip: string, email: string) => {
        const handler = () => 'login';
        Reflect.defineMetadata(
          AUTH_RATE_LIMIT_KEY,
          {
            limit: 2,
            windowMs: 60_000,
            keyByEmail: true,
          } as AuthRateLimitOptions,
          handler,
        );
        return {
          getHandler: () => handler,
          getClass: () => AuthController,
          switchToHttp: () => ({
            getRequest: () => ({
              ip,
              method: 'POST',
              route: { path: '/auth/login' },
              body: { email },
            }),
            getResponse: () => ({ setHeader: jest.fn() }),
          }),
        } as unknown as ExecutionContext;
      };

      // Exhaust IP 1.1.1.1 + acct A
      expect(guard.canActivate(makeCtx('1.1.1.1', 'a@test.com'))).toBe(true);
      expect(guard.canActivate(makeCtx('1.1.1.1', 'a@test.com'))).toBe(true);
      expect(() => guard.canActivate(makeCtx('1.1.1.1', 'a@test.com'))).toThrow(
        HttpException,
      );

      // Different IP + different account remains unaffected
      expect(guard.canActivate(makeCtx('2.2.2.2', 'b@test.com'))).toBe(true);

      // Same IP (1.1.1.1) with different account is still blocked by IP bucket
      expect(() => guard.canActivate(makeCtx('1.1.1.1', 'c@test.com'))).toThrow(
        HttpException,
      );

      // Same account (a@test.com) from a fresh IP is still blocked by account bucket
      expect(() => guard.canActivate(makeCtx('3.3.3.3', 'a@test.com'))).toThrow(
        HttpException,
      );
    });

    it('fails fast in AuthModule.onModuleInit when AUTH_ENCRYPTION_KEY or previous keys are missing/invalid', () => {
      const badMissing = new AuthModule({
        get: () => undefined,
      } as unknown as ConfigService);
      expect(() => badMissing.onModuleInit()).toThrow(/AUTH_ENCRYPTION_KEY/);

      const badPrev = new AuthModule({
        get: (k: string) => {
          if (k === 'AUTH_ENCRYPTION_KEY') return AUTH_ENCRYPTION_KEY;
          if (k === 'AUTH_ENCRYPTION_PREVIOUS_KEYS') return 'invalid-key';
          return undefined;
        },
      } as unknown as ConfigService);
      expect(() => badPrev.onModuleInit()).toThrow(/32 bytes/);

      const validModule = new AuthModule({
        get: (k: string) => {
          if (k === 'AUTH_ENCRYPTION_KEY') return AUTH_ENCRYPTION_KEY;
          if (k === 'AUTH_ENCRYPTION_PREVIOUS_KEYS') return AUTH_ENCRYPTION_KEY;
          return undefined;
        },
      } as unknown as ConfigService);
      expect(() => validModule.onModuleInit()).not.toThrow();
    });

    it('decrypts TOTP secrets encrypted under a rotated previous key and re-encrypts with the primary key', async () => {
      const oldKey =
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const newKey =
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const secret = mockAuthenticator.generateSecret();
      const oldCiphertext = encryptTotpSecret(secret, oldKey);

      expect(() => decryptTotpSecret(oldCiphertext, newKey)).toThrow();
      expect(decryptTotpSecret(oldCiphertext, newKey, oldKey)).toBe(secret);

      const reg = (await authService.register({
        username: 'rotated_user',
        email: 'rotated@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const user = usersStore.get(reg.user.id)!;
      user.twoFactorSecret = oldCiphertext;
      user.isTwoFactorEnabled = true;

      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'JWT_SECRET') return JWT_SECRET;
        if (key === 'JWT_REFRESH_SECRET') return JWT_REFRESH_SECRET;
        if (key === 'AUTH_ENCRYPTION_KEY') return newKey;
        if (key === 'AUTH_ENCRYPTION_PREVIOUS_KEYS') return oldKey;
        return undefined;
      });

      const code = `TOTP_${secret.slice(0, 6)}`;
      await authService.resetPasswordWith2FA(
        'rotated@gastrowise.test',
        code,
        'RotatedPass123!',
      );

      // Re-encrypted under newKey (decryptable without oldKey)
      expect(decryptTotpSecret(user.twoFactorSecret, newKey)).toBe(secret);
    });
  });

  describe('PR #48 Follow-up: Atomic OTP, Independent Buckets & Key Lifecycle', () => {
    it('prevents concurrent resetPassword requests from consuming the same OTP more than once', async () => {
      const reg = (await authService.register({
        username: 'race_user',
        email: 'race@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const userId = reg.user.id;
      const oldRefreshToken = reg.refreshToken;

      await authService.forgotPassword('race@gastrowise.test');
      const otp = sentOtps[sentOtps.length - 1];

      const results = await Promise.allSettled([
        authService.resetPassword(
          'race@gastrowise.test',
          otp,
          'FirstWinner123!',
        ),
        authService.resetPassword(
          'race@gastrowise.test',
          otp,
          'SecondLoser123!',
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(usersStore.get(userId)?.resetOtp).toBeNull();
      expect(usersStore.get(userId)?.hashedRefreshToken).toBeNull();
      await expect(
        authService.refresh(userId, oldRefreshToken),
      ).rejects.toThrow(ForbiddenException);
    });

    it('issues an atomic findOneAndUpdate conditional filter in UsersService.consumeResetOtpAndUpdatePassword', async () => {
      const execMock = jest
        .fn()
        .mockResolvedValue({ _id: '507f1f77bcf86cd799439011' });
      const findOneAndUpdateMock = jest
        .fn()
        .mockReturnValue({ exec: execMock });
      const usersSvc = new UsersService(
        { findOneAndUpdate: findOneAndUpdateMock } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const now = new Date('2026-12-04T00:00:00.000Z');
      await usersSvc.consumeResetOtpAndUpdatePassword(
        '507f1f77bcf86cd799439011',
        'hmac-sha256:abc',
        'hashed_pw',
        now,
      );

      expect(findOneAndUpdateMock).toHaveBeenCalledWith(
        {
          _id: '507f1f77bcf86cd799439011',
          status: 'active',
          resetOtp: 'hmac-sha256:abc',
          resetOtpExpiresAt: { $gt: now },
          $or: [
            { resetOtpAttempts: { $lt: 5 } },
            { resetOtpAttempts: { $exists: false } },
          ],
        },
        {
          $set: {
            password: 'hashed_pw',
            resetOtp: null,
            resetOtpExpiresAt: null,
            resetOtpAttempts: 0,
            hashedRefreshToken: null,
          },
        },
        { new: true },
      );
    });

    it('supports legacy plaintext OTP verification and atomic consumption during transition', async () => {
      const reg = (await authService.register({
        username: 'legacy_otp_user',
        email: 'legacy_otp@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const user = usersStore.get(reg.user.id)!;
      user.resetOtp = '654321';
      user.resetOtpExpiresAt = new Date(Date.now() + 10 * 60_000);

      await authService.resetPassword(
        'legacy_otp@gastrowise.test',
        '654321',
        'NewPassword123!',
      );
      expect(user.resetOtp).toBeNull();
      expect(user.hashedRefreshToken).toBeNull();
    });

    it('isolates rate-limit buckets independently across IPs and email accounts', () => {
      const reflector = new Reflector();
      const guard = new AuthRateLimitGuard(reflector, () => 1_700_000_000_000);
      const makeCtx = (ip: string, email: string) => {
        const handler = () => 'login';
        Reflect.defineMetadata(
          AUTH_RATE_LIMIT_KEY,
          {
            limit: 2,
            windowMs: 60_000,
            keyByEmail: true,
          } as AuthRateLimitOptions,
          handler,
        );
        return {
          getHandler: () => handler,
          getClass: () => AuthController,
          switchToHttp: () => ({
            getRequest: () => ({
              ip,
              method: 'POST',
              route: { path: '/auth/login' },
              body: { email },
            }),
            getResponse: () => ({ setHeader: jest.fn() }),
          }),
        } as unknown as ExecutionContext;
      };

      // Exhaust IP 1.1.1.1 + acct A
      expect(guard.canActivate(makeCtx('1.1.1.1', 'a@test.com'))).toBe(true);
      expect(guard.canActivate(makeCtx('1.1.1.1', 'a@test.com'))).toBe(true);
      expect(() => guard.canActivate(makeCtx('1.1.1.1', 'a@test.com'))).toThrow(
        HttpException,
      );

      // Different IP + different account remains unaffected
      expect(guard.canActivate(makeCtx('2.2.2.2', 'b@test.com'))).toBe(true);

      // Same IP (1.1.1.1) with different account is still blocked by IP bucket
      expect(() => guard.canActivate(makeCtx('1.1.1.1', 'c@test.com'))).toThrow(
        HttpException,
      );

      // Same account (a@test.com) from a fresh IP is still blocked by account bucket
      expect(() => guard.canActivate(makeCtx('3.3.3.3', 'a@test.com'))).toThrow(
        HttpException,
      );
    });

    it('fails fast in AuthModule.onModuleInit when AUTH_ENCRYPTION_KEY or previous keys are missing/invalid', () => {
      const badMissing = new AuthModule({
        get: () => undefined,
      } as unknown as ConfigService);
      expect(() => badMissing.onModuleInit()).toThrow(/AUTH_ENCRYPTION_KEY/);

      const badPrev = new AuthModule({
        get: (k: string) => {
          if (k === 'AUTH_ENCRYPTION_KEY') return AUTH_ENCRYPTION_KEY;
          if (k === 'AUTH_ENCRYPTION_PREVIOUS_KEYS') return 'invalid-key';
          return undefined;
        },
      } as unknown as ConfigService);
      expect(() => badPrev.onModuleInit()).toThrow(/32 bytes/);

      const validModule = new AuthModule({
        get: (k: string) => {
          if (k === 'AUTH_ENCRYPTION_KEY') return AUTH_ENCRYPTION_KEY;
          if (k === 'AUTH_ENCRYPTION_PREVIOUS_KEYS') return AUTH_ENCRYPTION_KEY;
          return undefined;
        },
      } as unknown as ConfigService);
      expect(() => validModule.onModuleInit()).not.toThrow();
    });

    it('decrypts TOTP secrets encrypted under a rotated previous key and re-encrypts with the primary key', async () => {
      const oldKey =
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const newKey =
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const secret = mockAuthenticator.generateSecret();
      const oldCiphertext = encryptTotpSecret(secret, oldKey);

      expect(() => decryptTotpSecret(oldCiphertext, newKey)).toThrow();
      expect(decryptTotpSecret(oldCiphertext, newKey, oldKey)).toBe(secret);

      const reg = (await authService.register({
        username: 'rotated_user',
        email: 'rotated@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as AuthResult;
      const user = usersStore.get(reg.user.id)!;
      user.twoFactorSecret = oldCiphertext;
      user.isTwoFactorEnabled = true;

      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'JWT_SECRET') return JWT_SECRET;
        if (key === 'JWT_REFRESH_SECRET') return JWT_REFRESH_SECRET;
        if (key === 'AUTH_ENCRYPTION_KEY') return newKey;
        if (key === 'AUTH_ENCRYPTION_PREVIOUS_KEYS') return oldKey;
        return undefined;
      });

      const code = `TOTP_${secret.slice(0, 6)}`;
      await authService.resetPasswordWith2FA(
        'rotated@gastrowise.test',
        code,
        'RotatedPass123!',
      );

      // Re-encrypted under newKey (decryptable without oldKey)
      expect(decryptTotpSecret(user.twoFactorSecret, newKey)).toBe(secret);
    });
  });
});
