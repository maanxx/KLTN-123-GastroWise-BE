import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';
import { User, UserSchema } from './schemas/user.schema';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { RegisterDto } from '../auth/dto/register.dto';
import { UpdateProfileDto } from '../auth/dto/update-profile.dto';
import { RolesGuard } from '../auth/roles.guard';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AuthService } from '../auth/auth.service';
import { CANONICAL_USER_ROLES } from '@shared/enums/roles.enum';

describe('RBAC Role Consistency & Real Mongoose Persistence Validation (PR #46 Follow-up)', () => {
  const UserModel: mongoose.Model<User> =
    (mongoose.models.RbacIntegrationUser as mongoose.Model<User> | undefined) ||
    mongoose.model<User>('RbacIntegrationUser', UserSchema);

  const pipe = new ValidationPipe({ whitelist: true, transform: true });

  it('validates canonical roles (user, owner, admin, super_admin) on real Mongoose UserSchema and rejects invalid roles', () => {
    for (const role of CANONICAL_USER_ROLES) {
      const doc = new UserModel({
        username: `test_${role}`,
        email: `${role}@gastrowise.test`,
        password: 'hashed_password_123',
        role,
        status: 'active',
      });
      expect(doc.validateSync()).toBeUndefined();
    }

    const invalidDoc = new UserModel({
      username: 'test_invalid',
      email: 'invalid@gastrowise.test',
      password: 'hashed_password_123',
      role: 'root_superuser',
      status: 'active',
    });
    const err = invalidDoc.validateSync();
    expect(err).toBeDefined();
    expect(err?.errors.role).toBeDefined();
  });

  it('validates UpdateUserDto and CreateUserDto against canonical roles via real ValidationPipe', async () => {
    const validUpdate = (await pipe.transform(
      { role: 'super_admin', status: 'active' },
      { type: 'body', metatype: UpdateUserDto },
    )) as UpdateUserDto;
    expect(validUpdate.role).toBe('super_admin');

    const validCreate = (await pipe.transform(
      {
        username: 'sa_user',
        email: 'sa@gastrowise.test',
        password: 'Password123!',
        role: 'super_admin',
      },
      { type: 'body', metatype: CreateUserDto },
    )) as CreateUserDto;
    expect(validCreate.role).toBe('super_admin');

    await expect(
      pipe.transform(
        { role: 'invalid_role' },
        { type: 'body', metatype: UpdateUserDto },
      ),
    ).rejects.toThrow();
  });

  it('prevents public registration from creating admin, super_admin, or owner accounts', async () => {
    const transformed = (await pipe.transform(
      {
        username: 'public_user',
        email: 'pub@gastrowise.test',
        password: 'Password123!',
        role: 'super_admin',
      },
      { type: 'body', metatype: RegisterDto },
    )) as Record<string, unknown>;

    expect(transformed.role).toBeUndefined();

    const createSpy = jest.fn().mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      username: 'public_user',
      email: 'pub@gastrowise.test',
      role: 'user',
      status: 'active',
    });
    const mockUsersService = {
      findOneByEmail: jest.fn().mockRejectedValue(new Error('not found')),
      create: createSpy,
      updateRefreshToken: jest.fn().mockResolvedValue(null),
    } as unknown as UsersService;

    const authService = new AuthService(
      mockUsersService,
      new JwtService({ secret: 'test-secret' }),
      new ConfigService({
        JWT_SECRET: 'test-jwt-secret',
        JWT_REFRESH_SECRET: 'test-refresh-secret',
      }),
    );

    await authService.register({
      username: 'public_user',
      email: 'pub@gastrowise.test',
      password: 'Password123!',
      role: 'super_admin',
    } as never);

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user' }),
    );
  });

  it('enforces hierarchical RolesGuard: super_admin satisfies admin & owner checks; admin cannot satisfy super_admin', () => {
    const makeCtx = (role: string, requiredRoles: string[]) => {
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValue(requiredRoles),
      } as unknown as Reflector;
      const guard = new RolesGuard(reflector);
      const ctx = {
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({ user: { sub: 'u1', role } }),
        }),
      } as never;
      return guard.canActivate(ctx);
    };

    expect(makeCtx('super_admin', ['admin'])).toBe(true);
    expect(makeCtx('super_admin', ['admin', 'owner'])).toBe(true);
    expect(makeCtx('super_admin', ['super_admin'])).toBe(true);
    expect(makeCtx('admin', ['admin'])).toBe(true);
    expect(makeCtx('owner', ['admin', 'owner'])).toBe(true);
    expect(makeCtx('owner', ['owner'])).toBe(true);
    expect(makeCtx('merchant', ['merchant'])).toBe(true);
    expect(makeCtx('restaurant_owner', ['restaurant_owner'])).toBe(true);
    // super_admin does NOT bypass business-only routes lacking 'admin'
    expect(() => makeCtx('super_admin', ['owner'])).toThrow(ForbiddenException);
    expect(() => makeCtx('super_admin', ['merchant'])).toThrow(
      ForbiddenException,
    );
    expect(() => makeCtx('super_admin', ['restaurant_owner'])).toThrow(
      ForbiddenException,
    );
    expect(() => makeCtx('admin', ['super_admin'])).toThrow(ForbiddenException);
    expect(() => makeCtx('owner', ['admin'])).toThrow(ForbiddenException);
    expect(() => makeCtx('user', ['admin'])).toThrow(ForbiddenException);
  });

  it('prevents admin from creating, updating, or deleting a super_admin account while allowing super_admin', async () => {
    const targetId = new mongoose.Types.ObjectId().toHexString();
    const mockUsersService = {
      create: jest
        .fn()
        .mockResolvedValue({ _id: targetId, role: 'super_admin' }),
      findOne: jest.fn().mockResolvedValue({
        _id: targetId,
        email: 'sa@gastrowise.test',
        role: 'super_admin',
        status: 'active',
      }),
      update: jest.fn().mockResolvedValue({
        _id: targetId,
        email: 'sa@gastrowise.test',
        role: 'super_admin',
        status: 'active',
      }),
      remove: jest.fn().mockResolvedValue({ _id: targetId }),
    } as unknown as UsersService;

    const controller = new UsersController(mockUsersService);

    expect(() =>
      controller.create(
        { user: { sub: 'admin-1', role: 'admin' } },
        {
          username: 'new_sa',
          email: 'new_sa@gastrowise.test',
          password: 'Password123!',
          role: 'super_admin',
        },
      ),
    ).toThrow(ForbiddenException);

    await expect(
      controller.update({ user: { sub: 'admin-1', role: 'admin' } }, targetId, {
        status: 'banned',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.remove({ user: { sub: 'admin-1', role: 'admin' } }, targetId),
    ).rejects.toThrow(ForbiddenException);

    // super_admin can perform all three
    await expect(
      controller.create(
        { user: { sub: 'sa-1', role: 'super_admin' } },
        {
          username: 'new_sa',
          email: 'new_sa@gastrowise.test',
          password: 'Password123!',
          role: 'super_admin',
        },
      ),
    ).resolves.toBeDefined();

    await expect(
      controller.update(
        { user: { sub: 'sa-1', role: 'super_admin' } },
        targetId,
        { firstName: 'Updated SA' },
      ),
    ).resolves.toBeDefined();
  });

  it('strips password, email, role, status, and security fields from UpdateProfileDto', async () => {
    const transformed = (await pipe.transform(
      {
        firstName: 'Legit',
        role: 'super_admin',
        status: 'banned',
        password: 'hacked',
        email: 'hacked@evil.com',
        twoFactorSecret: 'SECRET',
        hashedRefreshToken: 'HASH',
      },
      { type: 'body', metatype: UpdateProfileDto },
    )) as Record<string, unknown>;

    expect(transformed).toEqual({ firstName: 'Legit' });
  });
});
