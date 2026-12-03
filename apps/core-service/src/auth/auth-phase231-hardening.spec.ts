import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import * as bcrypt from 'bcrypt';
import { join } from 'path';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import {
  AVATAR_UPLOAD_DIR,
  generateSafeAvatarFilename,
  hasValidImageMagicBytes,
  isAllowedAvatarFile,
  MAX_AVATAR_FILE_SIZE_BYTES,
  UPLOADS_ROOT_DIR,
  verifyUploadedAvatarSignature,
} from './avatar-upload.util';
import { UsersService } from '../users/users.service';
import { UserSchema } from '../users/schemas/user.schema';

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

interface MockUser {
  _id: string;
  username: string;
  email: string;
  password: string;
  role: string;
  status: string;
  hashedRefreshToken: string | null;
  resetOtp: string | null;
  resetOtpExpiresAt: Date | null;
  resetOtpAttempts: number;
  toObject: () => Record<string, unknown>;
}

describe('Phase 2.3.1 Security Hardening (OTP Lockout, Avatar Upload, Regex & Pagination)', () => {
  const JWT_SECRET = 'phase231_jwt_secret_key_32_characters_min';
  const JWT_REFRESH_SECRET = 'phase231_refresh_secret_key_32_chars_min';
  const AUTH_ENCRYPTION_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const usersStore = new Map<string, MockUser>();

  const makeUser = (partial: Partial<MockUser>): MockUser => {
    const id = partial._id ?? `user_${usersStore.size + 1}`;
    const record: MockUser = {
      _id: id,
      username: partial.username ?? `user_${id}`,
      email: partial.email ?? `${id}@gastrowise.test`,
      password: partial.password ?? '',
      role: partial.role ?? 'user',
      status: partial.status ?? 'active',
      hashedRefreshToken: partial.hashedRefreshToken ?? null,
      resetOtp: partial.resetOtp ?? null,
      resetOtpExpiresAt: partial.resetOtpExpiresAt ?? null,
      resetOtpAttempts: partial.resetOtpAttempts ?? 0,
      toObject: () => ({ ...record }),
    };
    return record;
  };

  const mockUsersService = {
    create: jest.fn(async (dto: Partial<MockUser>) => {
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
    update: jest.fn((id: string, patch: Partial<MockUser>) => {
      const u = usersStore.get(id);
      if (!u) return Promise.reject(new Error('Not found'));
      Object.assign(u, patch);
      return Promise.resolve(u);
    }),
    recordFailedResetOtpAttempt: jest.fn(
      (id: string, maxAttempts: number = 5) => {
        const u = usersStore.get(id);
        if (!u || u.resetOtp === null) return Promise.resolve(null);
        u.resetOtpAttempts = (u.resetOtpAttempts ?? 0) + 1;
        if (u.resetOtpAttempts >= maxAttempts) {
          u.resetOtp = null;
          u.resetOtpExpiresAt = null;
        }
        return Promise.resolve(u);
      },
    ),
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
          u.resetOtpExpiresAt.getTime() <= now.getTime() ||
          (u.resetOtpAttempts ?? 0) >= 5
        ) {
          return Promise.resolve(null);
        }
        u.password = hashedPassword;
        u.resetOtp = null;
        u.resetOtpExpiresAt = null;
        u.resetOtpAttempts = 0;
        u.hashedRefreshToken = null;
        return Promise.resolve(u);
      },
    ),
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
  let authController: AuthController;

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
        AuthRateLimitGuard,
        { provide: UsersService, useValue: mockUsersService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    authService = moduleRef.get(AuthService);
    authController = moduleRef.get(AuthController);
  });

  describe('1. Atomic OTP Lockout & Single-Use Consumption', () => {
    it('defines resetOtpAttempts on UserSchema with default 0', () => {
      expect(UserSchema.path('resetOtpAttempts')).toBeDefined();
    });

    it('invalidates OTP after 5 sequential failures, rejects subsequent correct OTP, and resets on new issuance', async () => {
      const reg = (await authService.register({
        username: 'lockout_seq',
        email: 'lockout_seq@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as { user: { id: string } };
      const userId = reg.user.id;

      await authService.forgotPassword('lockout_seq@gastrowise.test');
      const correctOtp = sentOtps[sentOtps.length - 1];
      const wrongOtp = correctOtp === '000000' ? '111111' : '000000';

      for (let i = 1; i <= 4; i++) {
        await expect(
          authService.resetPassword(
            'lockout_seq@gastrowise.test',
            wrongOtp,
            'NewPass123!',
          ),
        ).rejects.toThrow(BadRequestException);
        const u = usersStore.get(userId)!;
        expect(u.resetOtpAttempts).toBe(i);
        expect(u.resetOtp).toBeTruthy();
      }

      // 5th wrong attempt invalidates both resetOtp and resetOtpExpiresAt
      await expect(
        authService.resetPassword(
          'lockout_seq@gastrowise.test',
          wrongOtp,
          'NewPass123!',
        ),
      ).rejects.toThrow(BadRequestException);

      const lockedUser = usersStore.get(userId)!;
      expect(lockedUser.resetOtpAttempts).toBe(5);
      expect(lockedUser.resetOtp).toBeNull();
      expect(lockedUser.resetOtpExpiresAt).toBeNull();

      // Even the previously valid OTP is now rejected
      await expect(
        authService.resetPassword(
          'lockout_seq@gastrowise.test',
          correctOtp,
          'NewPass123!',
        ),
      ).rejects.toThrow(BadRequestException);

      // Issuing a new OTP resets resetOtpAttempts to 0 and allows successful reset
      await authService.forgotPassword('lockout_seq@gastrowise.test');
      const freshOtp = sentOtps[sentOtps.length - 1];
      expect(usersStore.get(userId)?.resetOtpAttempts).toBe(0);

      await authService.resetPassword(
        'lockout_seq@gastrowise.test',
        freshOtp,
        'FinalPass123!',
      );
      const afterReset = usersStore.get(userId)!;
      expect(afterReset.resetOtpAttempts).toBe(0);
      expect(afterReset.resetOtp).toBeNull();
      expect(afterReset.resetOtpExpiresAt).toBeNull();
      expect(afterReset.hashedRefreshToken).toBeNull();
    });

    it('invalidates OTP under concurrent wrong-OTP attempts', async () => {
      const reg = (await authService.register({
        username: 'lockout_conc',
        email: 'lockout_conc@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as { user: { id: string } };
      const userId = reg.user.id;

      await authService.forgotPassword('lockout_conc@gastrowise.test');
      const correctOtp = sentOtps[sentOtps.length - 1];
      const wrongOtp = correctOtp === '000000' ? '111111' : '000000';

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          authService.resetPassword(
            'lockout_conc@gastrowise.test',
            wrongOtp,
            'NewPass123!',
          ),
        ),
      );
      expect(results.every((r) => r.status === 'rejected')).toBe(true);
      expect(usersStore.get(userId)?.resetOtpAttempts).toBe(5);
      expect(usersStore.get(userId)?.resetOtp).toBeNull();
      expect(usersStore.get(userId)?.resetOtpExpiresAt).toBeNull();
    });

    it('rejects expired OTP with generic error without leaking existence', async () => {
      const reg = (await authService.register({
        username: 'expired_otp',
        email: 'expired_otp@gastrowise.test',
        password: 'OldPassword123!',
      })) as unknown as { user: { id: string } };
      await authService.forgotPassword('expired_otp@gastrowise.test');
      const otp = sentOtps[sentOtps.length - 1];
      usersStore.get(reg.user.id)!.resetOtpExpiresAt = new Date(
        Date.now() - 1000,
      );

      await expect(
        authService.resetPassword(
          'expired_otp@gastrowise.test',
          otp,
          'NewPass123!',
        ),
      ).rejects.toThrow('Mã xác minh OTP không chính xác hoặc đã hết hạn!');
    });

    it('builds atomic MongoDB pipeline in UsersService.recordFailedResetOtpAttempt', async () => {
      const execMock = jest.fn().mockResolvedValue(null);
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

      await usersSvc.recordFailedResetOtpAttempt('507f1f77bcf86cd799439011', 5);

      expect(findOneAndUpdateMock).toHaveBeenCalledWith(
        { _id: '507f1f77bcf86cd799439011', resetOtp: { $ne: null } },
        expect.any(Array),
        { new: true },
      );
    });
  });

  describe('2. Avatar Upload Security (Size, Signature, Filename & Path Alignment)', () => {
    it('aligns AVATAR_UPLOAD_DIR inside UPLOADS_ROOT_DIR and enforces 5MB limit', () => {
      expect(MAX_AVATAR_FILE_SIZE_BYTES).toBe(5 * 1024 * 1024);
      expect(AVATAR_UPLOAD_DIR).toBe(join(UPLOADS_ROOT_DIR, 'avatars'));
    });

    it('rejects path traversal, SVG/HTML/executable types, and generates server-side UUID filenames', () => {
      expect(isAllowedAvatarFile('../../etc/passwd.png', 'image/png')).toBe(
        false,
      );
      expect(isAllowedAvatarFile('avatar.svg', 'image/svg+xml')).toBe(false);
      expect(isAllowedAvatarFile('shell.php', 'image/png')).toBe(false);
      expect(isAllowedAvatarFile('photo.jpg', 'image/jpeg')).toBe(true);

      const safeName = generateSafeAvatarFilename('image/png');
      expect(safeName).toMatch(/^[0-9a-f-]{36}\.png$/);
    });

    it('validates image magic bytes and rejects oversized or spoofed files while preserving upload response contract', () => {
      const validPng = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]);
      const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const spoofedText = Buffer.from('<html><script>alert(1)</script></html>');

      expect(hasValidImageMagicBytes(validPng, 'image/png')).toBe(true);
      expect(hasValidImageMagicBytes(validJpeg, 'image/jpeg')).toBe(true);
      expect(hasValidImageMagicBytes(spoofedText, 'image/png')).toBe(false);

      expect(() =>
        verifyUploadedAvatarSignature({
          buffer: validPng,
          mimetype: 'image/png',
          size: MAX_AVATAR_FILE_SIZE_BYTES + 1,
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        verifyUploadedAvatarSignature({
          buffer: spoofedText,
          mimetype: 'image/png',
          size: spoofedText.length,
        }),
      ).toThrow(BadRequestException);

      const res = authController.uploadAvatar({
        filename: 'server-uuid.png',
        mimetype: 'image/png',
        size: validPng.length,
        buffer: validPng,
      } as Express.Multer.File);
      expect(res).toEqual({
        picture: 'http://localhost:8080/uploads/avatars/server-uuid.png',
      });
    });
  });

  describe('3. UsersService.findAll Regex Escaping & Pagination Clamping', () => {
    it('escapes regex metacharacters as literals and clamps invalid/oversized page and limit values', async () => {
      const execFind = jest.fn().mockResolvedValue([]);
      const limitMock = jest.fn().mockReturnValue({ exec: execFind });
      const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
      const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
      const findMock = jest.fn().mockReturnValue({ sort: sortMock });
      const countMock = jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) });

      const usersSvc = new UsersService(
        { find: findMock, countDocuments: countMock } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      interface FindAllResult {
        data: unknown[];
        total: number;
        page: number;
        limit: number;
        totalPages: number;
      }

      // Oversized limit + negative page + ReDoS regex payload
      const res1 = (await usersSvc.findAll({
        page: '-5',
        limit: '999999',
        search: '(a+)+.*$^[foo]',
      })) as FindAllResult;

      expect(res1).toEqual({
        data: [],
        total: 0,
        page: 1,
        limit: 100,
        totalPages: 0,
      });
      expect(skipMock).toHaveBeenCalledWith(0);
      expect(limitMock).toHaveBeenCalledWith(100);
      expect(findMock).toHaveBeenCalledWith({
        $or: [
          {
            username: {
              $regex: '\\(a\\+\\)\\+\\.\\*\\$\\^\\[foo\\]',
              $options: 'i',
            },
          },
          {
            email: {
              $regex: '\\(a\\+\\)\\+\\.\\*\\$\\^\\[foo\\]',
              $options: 'i',
            },
          },
          {
            firstName: {
              $regex: '\\(a\\+\\)\\+\\.\\*\\$\\^\\[foo\\]',
              $options: 'i',
            },
          },
          {
            lastName: {
              $regex: '\\(a\\+\\)\\+\\.\\*\\$\\^\\[foo\\]',
              $options: 'i',
            },
          },
        ],
      });

      // Non-numeric / zero inputs fall back cleanly
      const res2 = (await usersSvc.findAll({
        page: 'abc',
        limit: '0',
      })) as FindAllResult;
      expect(res2.page).toBe(1);
      expect(res2.limit).toBe(10);
    });
  });
});
