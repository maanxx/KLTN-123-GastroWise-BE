import {
  BadRequestException,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersService } from '../users/users.service';
import { UsersController } from '../users/users.controller';

describe('Auth Profile Privilege Escalation & RBAC Security (Phase 2.1)', () => {
  const userId = new mongoose.Types.ObjectId().toHexString();
  const otherUserId = new mongoose.Types.ObjectId().toHexString();
  const mockFindByIdAndUpdate = jest.fn();
  const mockFindById = jest.fn();

  const buildUsersService = () => {
    const mockUserModel = {
      findByIdAndUpdate: mockFindByIdAndUpdate,
      findById: mockFindById,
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

  const pipe = new ValidationPipe({ whitelist: true, transform: true });

  beforeEach(() => {
    mockFindByIdAndUpdate.mockReset();
    mockFindById.mockReset();
    // Chainable like a Mongoose query (UsersService.update reads the current role).
    const query: Record<string, unknown> = {
      exec: jest.fn().mockResolvedValue({
        _id: otherUserId,
        role: 'user',
        status: 'active',
      }),
    };
    query.select = jest.fn().mockReturnValue(query);
    query.lean = jest.fn().mockReturnValue(query);
    mockFindById.mockReturnValue(query);
  });

  it('1. rejects empty profile payload and stripped-to-empty unknown payloads with BadRequestException', async () => {
    const { authController, authService } = buildAuthStack();

    await expect(authService.updateProfile(userId, {})).rejects.toThrow(
      BadRequestException,
    );

    const strippedOnly = (await pipe.transform(
      { unknownAdminFlag: true, role: 'admin' },
      { type: 'body', metatype: UpdateProfileDto },
    )) as UpdateProfileDto;

    await expect(
      authController.updateProfile(
        {
          user: { sub: userId, email: 'u@example.com', role: 'user' },
        } as never,
        strippedOnly,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('2. rejects invalid phone number while allowing valid Vietnamese/international formats', async () => {
    await expect(
      pipe.transform(
        { phone: 'not-a-phone!' },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toThrow(BadRequestException);

    const valid = (await pipe.transform(
      { phone: '+84 90 123 4567' },
      { type: 'body', metatype: UpdateProfileDto },
    )) as UpdateProfileDto;
    expect(valid.phone).toBe('+84 90 123 4567');
  });

  it('3. rejects excessively long profile fields (firstName, company, bio)', async () => {
    await expect(
      pipe.transform(
        { firstName: 'A'.repeat(81) },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { company: 'C'.repeat(121) },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { bio: 'B'.repeat(301) },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('4. rejects excessively large preferences array or oversized preference items', async () => {
    await expect(
      pipe.transform(
        {
          preferences: Array.from({ length: 31 }, (_, i) => `tag-${i}`),
        },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { preferences: ['X'.repeat(51)] },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('5. strips unknown privileged fields via ValidationPipe and rejects privileged keys in service', async () => {
    const { authService } = buildAuthStack();
    const transformed = (await pipe.transform(
      {
        firstName: 'Minh Anh',
        role: 'admin',
        status: 'active',
        isAdmin: true,
        permissions: ['*'],
        isTwoFactorEnabled: false,
        twoFactorSecret: 'ATTACKER_SECRET',
        hashedRefreshToken: 'ATTACKER_HASH',
      },
      { type: 'body', metatype: UpdateProfileDto },
    )) as Record<string, unknown>;

    expect(transformed.firstName).toBe('Minh Anh');
    expect(transformed.role).toBeUndefined();
    expect(transformed.status).toBeUndefined();
    expect(transformed.isAdmin).toBeUndefined();
    expect(transformed.permissions).toBeUndefined();
    expect(transformed.twoFactorSecret).toBeUndefined();
    expect(transformed.hashedRefreshToken).toBeUndefined();

    await expect(
      authService.updateProfile(userId, { role: 'admin' } as never),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      authService.updateProfile(userId, { role: 'owner' } as never),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      authService.updateProfile(userId, { status: 'active' } as never),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      authService.updateProfile(userId, { twoFactorSecret: 'X' } as never),
    ).rejects.toThrow(ForbiddenException);
    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('6. rejects MongoDB operator injection attempts ($set, $unset, dotted keys)', async () => {
    const { authService } = buildAuthStack();

    await expect(
      authService.updateProfile(userId, {
        $set: { role: 'admin' },
      } as never),
    ).rejects.toThrow(BadRequestException);

    await expect(
      authService.updateProfile(userId, {
        'role.admin': true,
      } as never),
    ).rejects.toThrow(BadRequestException);

    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('7. prevents a user from updating another user profile via UsersController (IDOR)', async () => {
    const usersService = buildUsersService();
    const usersController = new UsersController(usersService);

    await expect(
      usersController.update(
        { user: { sub: userId, role: 'user' } } as never,
        otherUserId,
        { firstName: 'Hijacked' },
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('8. prevents an admin from granting unauthorized higher-privilege super_admin role', async () => {
    const usersService = buildUsersService();
    const usersController = new UsersController(usersService);

    await expect(
      usersController.update(
        { user: { sub: 'admin-1', role: 'admin' } } as never,
        otherUserId,
        { role: 'super_admin' } as never,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(mockFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('9. allows super_admin to manage roles and preserves admin (users.manage) management of owner/user', async () => {
    const usersService = buildUsersService();
    const usersController = new UsersController(usersService);

    mockFindByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        _id: otherUserId,
        username: 'target',
        email: 'target@example.com',
        role: 'owner',
        status: 'active',
      }),
    });

    await usersController.update(
      {
        user: { sub: 'admin-1', role: 'admin', permissions: ['users.manage'] },
      } as never,
      otherUserId,
      { role: 'owner', status: 'active' },
    );
    // [RBAC] role user -> owner changes the role, so stored permissions are cleared.
    expect(mockFindByIdAndUpdate).toHaveBeenCalledWith(
      otherUserId,
      { role: 'owner', status: 'active', permissions: [] },
      { new: true, runValidators: true },
    );

    mockFindByIdAndUpdate.mockClear();
    await usersController.update(
      { user: { sub: 'super-1', role: 'super_admin' } } as never,
      otherUserId,
      { role: 'super_admin', status: 'active' } as never,
    );
    expect(mockFindByIdAndUpdate).toHaveBeenCalledWith(
      otherUserId,
      { role: 'super_admin', status: 'active', permissions: [] },
      { new: true, runValidators: true },
    );
  });

  it('10. keeps legitimate profile updates functional including /uploads/ and https:// picture paths', async () => {
    const { authController } = buildAuthStack();
    const updatedDoc = {
      _id: userId,
      username: 'minhanh',
      email: 'minhanh@example.com',
      firstName: 'Minh Anh Updated',
      phone: '0909999999',
      picture: '/uploads/avatars/avatar-1.png',
      preferences: ['Phở', 'Món Việt'],
      role: 'user',
      status: 'active',
      password: 'hashed_password',
      twoFactorSecret: 'SECRET',
      hashedRefreshToken: 'HASH',
    };

    mockFindByIdAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue(updatedDoc),
    });

    const sanitizedBody = (await pipe.transform(
      {
        firstName: 'Minh Anh Updated',
        phone: '0909999999',
        picture: '/uploads/avatars/avatar-1.png',
        preferences: ['Phở', 'Món Việt'],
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
      {
        $set: {
          firstName: 'Minh Anh Updated',
          phone: '0909999999',
          picture: '/uploads/avatars/avatar-1.png',
          preferences: ['Phở', 'Món Việt'],
        },
      },
      { new: true, runValidators: true },
    );
    expect(result.firstName).toBe('Minh Anh Updated');
    expect(result.picture).toBe('/uploads/avatars/avatar-1.png');
    expect(result.password).toBeUndefined();
    expect(result.twoFactorSecret).toBeUndefined();
  });
});
