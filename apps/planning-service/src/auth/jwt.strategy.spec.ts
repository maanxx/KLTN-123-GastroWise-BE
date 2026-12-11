import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';
import { CoreApiClient } from '../acl/core-api.client';

describe('JwtStrategy (Planning Service)', () => {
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
    const mockCoreApiClient = {
      getUserAuthStatus: jest.fn(),
    } as unknown as CoreApiClient;

    expect(
      () =>
        new JwtStrategy(
          mockConfigService as unknown as ConfigService,
          mockCoreApiClient,
        ),
    ).toThrow(/JWT_SECRET must be set/);
  });

  it('should validate and extract standardized active user payload', async () => {
    const mockCoreApiClient = {
      getUserAuthStatus: jest.fn().mockResolvedValue({
        userId: 'user-id-789',
        status: 'active',
        role: 'user',
      }),
    } as unknown as CoreApiClient;

    const strategy = new JwtStrategy(validConfigService, mockCoreApiClient);

    const payload = {
      sub: 'user-id-789',
      email: 'planner@gastrowise.com',
      role: 'user',
    };

    const user = await strategy.validate(payload);
    expect(user).toEqual({
      userId: 'user-id-789',
      sub: 'user-id-789',
      email: 'planner@gastrowise.com',
      role: 'user',
      // [RBAC] no stored permissions -> none in effect
      permissions: [],
      status: 'active',
    });
  });

  it('should reject banned accounts in Planning Service via Core auth-status check', async () => {
    const mockCoreApiClient = {
      getUserAuthStatus: jest.fn().mockResolvedValue({
        userId: 'banned-planner-1',
        status: 'banned',
        role: 'user',
      }),
    } as unknown as CoreApiClient;

    const strategy = new JwtStrategy(validConfigService, mockCoreApiClient);

    await expect(
      strategy.validate({
        sub: 'banned-planner-1',
        email: 'banned@gastrowise.com',
        role: 'user',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should fail closed when Core auth-status lookup fails', async () => {
    const mockCoreApiClient = {
      getUserAuthStatus: jest
        .fn()
        .mockRejectedValue(new Error('Core unavailable')),
    } as unknown as CoreApiClient;

    const strategy = new JwtStrategy(validConfigService, mockCoreApiClient);

    await expect(
      strategy.validate({
        sub: 'user-id-789',
        email: 'planner@gastrowise.com',
        role: 'user',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('should throw UnauthorizedException when payload lacks sub', async () => {
    const mockCoreApiClient = {
      getUserAuthStatus: jest.fn(),
    } as unknown as CoreApiClient;

    const strategy = new JwtStrategy(validConfigService, mockCoreApiClient);

    await expect(strategy.validate({ email: 'bad@token' })).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
