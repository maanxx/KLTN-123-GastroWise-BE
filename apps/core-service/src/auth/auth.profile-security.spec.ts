import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersService } from '../users/users.service';
import { UsersController } from '../users/users.controller';

describe('Auth Profile Privilege Escalation Security (Phase 2.1)', () => {
  const userId = new mongoose.Types.ObjectId().toHexString();
  const mockFindByIdAndUpdate = jest.fn();

  const buildUsersService = () => {
    const mockUserModel = {
      findByIdAndUpdate: mockFindByIdAndUpdate,
    };
    return new UsersService(
      mockUserModel as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  };

  const buildAuthStack = () => {
    const usersService = buildUsersService();
    const jwtService = new JwtService({ secret: 'test-secret' });
    const configService = new ConfigService({});
    const authService = new AuthService(
      usersService,
      jwtService,
      configService,
    );
    const authController = new AuthController(authService);
    return { usersService, authService, authController };
  };

  beforeEach(() => {
    mockFindByIdAndUpdate.mockReset();
  });

  it('ValidationPipe strips privileged fields from UpdateProfileDto while preserving allowed fields', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const payload = {
      firstName: 'Minh Anh',
      phone: '0901234567',
      bio: 'Food lover',
      preferences: ['Phở', 'Món Việt'],
      role: 'admin',
      status: 'active',
      isTwoFactorEnabled: false,
      twoFactorSecret: 'ATTACKER_SECRET',
      hashedRefreshToken: 'ATTACKER_HASH',
    };

    const transformed = (await pipe.transform(payload, {
      type: 'body',
      metatype: UpdateProfileDto,
    })) as Record<string, unknown>;

    expect(transformed.firstName).toBe('Minh Anh');
    expect(transformed.phone).toBe('0901234567');
    expect(transformed.bio).toBe('Food lover');
    expect(transformed.preferences).toEqual(['Phở', 'Món Việt']);
    expect(transformed.role).toBeUndefined();
    expect(transformed.status).toBeUndefined();
    expect(transformed.isTwoFactorEnabled).toBeUndefined();
    expect(transformed.twoFactorSecret).toBeUndefined();
    expect(transformed.hashedRefreshToken).toBeUndefined();
  });

  it('allows normal user to update legitimate profile fields through AuthController -> AuthService -> UsersService', async () => {
    const { authController } = buildAuthStack();
    const updatedDoc = {
      _id: userId,
      username: 'minhanh',
      email: 'minhanh@example.com',
      firstName: 'Minh Anh Updated',
      phone: '0909999999',
      role: 'user',
      status: 'active',
      password: 'hashed_password',
      twoFactorSecret: 'SECRET',
      hashedRefreshToken: 'HASH',
    };

    mockFindByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue(updatedDoc),
    });

    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const sanitizedBody = (await pipe.transform(
      {
        firstName: 'Minh Anh Updated',
        phone: '0909999999',
        role: 'admin',
        status: 'banned',
      },
      { type: 'body', metatype: UpdateProfileDto },
    )) as UpdateProfileDto;

    const result = (await authController.updateProfile(
      {
        user: { sub: userId, email: 'minhanh@example.com', role: 'user' },
      } as never,
      sanitizedBody,
    )) as Record<string, unknown>;

    expect(mockFindByIdAndUpdate).toHaveBeenCalledWith(
      userId,
      { $set: { firstName: 'Minh Anh Updated', phone: '0909999999' } },
      { new: true, runValidators: true },
    );
    expect(result.firstName).toBe('Minh Anh Updated');
    expect(result.role).toBe('user');
    expect(result.password).toBeUndefined();
    expect(result.twoFactorSecret).toBeUndefined();
  });

  it('rejects direct AuthService.updateProfile attempts to escalate role to admin or owner', async () => {
    const { authService } = buildAuthStack();

    await expect(
      authService.updateProfile(userId, { role: 'admin' } as never),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      authService.updateProfile(userId, { role: 'owner' } as never),
    ).rejects.toThrow(ForbiddenException);

    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects attempts to unban self or modify 2FA secret / refresh token via updateProfile', async () => {
    const { authService } = buildAuthStack();

    await expect(
      authService.updateProfile(userId, { status: 'active' } as never),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      authService.updateProfile(userId, {
        isTwoFactorEnabled: false,
        twoFactorSecret: 'HIJACK',
      } as never),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      authService.updateProfile(userId, {
        hashedRefreshToken: 'HIJACK_REFRESH',
      } as never),
    ).rejects.toThrow(ForbiddenException);

    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('preserves admin user-management role/status updates via UsersController while stripping for non-admins', async () => {
    const usersService = buildUsersService();
    const usersController = new UsersController(usersService);

    mockFindByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: userId,
        username: 'target',
        email: 'target@example.com',
        role: 'owner',
        status: 'active',
      }),
    });

    await usersController.update(
      { user: { sub: 'admin-1', role: 'admin' } } as never,
      userId,
      { role: 'owner', status: 'active' },
    );
    expect(mockFindByIdAndUpdate).toHaveBeenCalledWith(
      userId,
      { role: 'owner', status: 'active' },
      { new: true, runValidators: true },
    );

    mockFindByIdAndUpdate.mockClear();
    await usersController.update(
      { user: { sub: userId, role: 'user' } } as never,
      userId,
      { firstName: 'Self', role: 'admin', status: 'banned' },
    );
    expect(mockFindByIdAndUpdate).toHaveBeenCalledWith(
      userId,
      { firstName: 'Self' },
      { new: true, runValidators: true },
    );
  });
});
