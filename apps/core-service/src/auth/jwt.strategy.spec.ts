import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';
import { UsersService } from '../users/users.service';

describe('JwtStrategy (Core Service)', () => {
  const validConfigService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'JWT_SECRET') return 'test-valid-secret-key-32chars!';
      return undefined;
    }),
  } as unknown as ConfigService;

  it('should fail fast if JWT_SECRET is not configured', () => {
    const mockConfigService = {
      get: jest.fn().mockReturnValue(undefined),
    };
    const mockUsersService = { findOne: jest.fn() } as unknown as UsersService;

    expect(
      () =>
        new JwtStrategy(
          mockConfigService as unknown as ConfigService,
          mockUsersService,
        ),
    ).toThrow(/JWT_SECRET must be set/);
  });

  it('should validate and extract standardized active user payload', async () => {
    const mockUsersService = {
      findOne: jest.fn().mockResolvedValue({
        _id: 'user-id-456',
        email: 'user@gastrowise.com',
        role: 'admin',
        status: 'active',
      }),
    } as unknown as UsersService;

    const strategy = new JwtStrategy(validConfigService, mockUsersService);

    const payload = {
      sub: 'user-id-456',
      email: 'user@gastrowise.com',
      role: 'admin',
    };

    const user = await strategy.validate(payload);
    expect(user).toEqual({
      userId: 'user-id-456',
      sub: 'user-id-456',
      email: 'user@gastrowise.com',
      role: 'admin',
      // [RBAC] no stored permissions -> none in effect
      permissions: [],
      status: 'active',
    });
  });

  it('should reject banned accounts immediately with UnauthorizedException', async () => {
    const mockUsersService = {
      findOne: jest.fn().mockResolvedValue({
        _id: 'banned-user-1',
        email: 'banned@gastrowise.com',
        role: 'user',
        status: 'banned',
      }),
    } as unknown as UsersService;

    const strategy = new JwtStrategy(validConfigService, mockUsersService);

    await expect(
      strategy.validate({
        sub: 'banned-user-1',
        email: 'banned@gastrowise.com',
        role: 'user',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should reject missing or deleted accounts with UnauthorizedException', async () => {
    const mockUsersService = {
      findOne: jest.fn().mockRejectedValue(new Error('Not found')),
    } as unknown as UsersService;

    const strategy = new JwtStrategy(validConfigService, mockUsersService);

    await expect(
      strategy.validate({
        sub: 'deleted-user-1',
        email: 'deleted@gastrowise.com',
        role: 'user',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should throw UnauthorizedException when payload lacks sub', async () => {
    const mockUsersService = { findOne: jest.fn() } as unknown as UsersService;

    const strategy = new JwtStrategy(validConfigService, mockUsersService);

    await expect(strategy.validate({ email: 'bad@token' })).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
