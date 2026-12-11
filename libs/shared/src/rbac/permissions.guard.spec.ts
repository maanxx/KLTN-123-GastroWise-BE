import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  OwnerScoped,
  PermissionsGuard,
  RequirePermissions,
} from './permissions.guard';

class FakeController {
  @RequirePermissions('menu.update')
  ownerScopedOrAdmin() {}

  @RequirePermissions('users.manage', 'users.read')
  adminOnlyTwoPermissions() {}

  noMetadata() {}
}
OwnerScoped()(
  FakeController.prototype,
  'ownerScopedOrAdmin',
  Object.getOwnPropertyDescriptor(
    FakeController.prototype,
    'ownerScopedOrAdmin',
  )!,
);

const contextFor = (
  handler: keyof FakeController,
  user: unknown,
): ExecutionContext =>
  ({
    getHandler: () => FakeController.prototype[handler],
    getClass: () => FakeController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

describe('PermissionsGuard', () => {
  const guard = new PermissionsGuard(new Reflector());

  it('lets an endpoint without permission metadata through (other guards decide)', () => {
    expect(guard.canActivate(contextFor('noMetadata', undefined))).toBe(true);
  });

  it('refuses when there is no authenticated user', () => {
    expect(() =>
      guard.canActivate(contextFor('adminOnlyTwoPermissions', undefined)),
    ).toThrow(ForbiddenException);
  });

  it('lets super_admin through without stored permissions', () => {
    expect(
      guard.canActivate(
        contextFor('adminOnlyTwoPermissions', { role: 'super_admin' }),
      ),
    ).toBe(true);
  });

  it('requires an admin to hold every listed permission', () => {
    expect(() =>
      guard.canActivate(
        contextFor('adminOnlyTwoPermissions', {
          role: 'admin',
          permissions: ['users.read'],
        }),
      ),
    ).toThrow('Missing permission(s): [users.manage]');
    expect(
      guard.canActivate(
        contextFor('adminOnlyTwoPermissions', {
          role: 'admin',
          permissions: ['users.read', 'users.manage'],
        }),
      ),
    ).toBe(true);
  });

  it('refuses an admin with no permissions (no default grant)', () => {
    expect(() =>
      guard.canActivate(
        contextFor('ownerScopedOrAdmin', { role: 'admin', permissions: [] }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(contextFor('ownerScopedOrAdmin', { role: 'admin' })),
    ).toThrow(ForbiddenException);
  });

  it('lets an owner through only on owner-scoped endpoints', () => {
    expect(
      guard.canActivate(contextFor('ownerScopedOrAdmin', { role: 'owner' })),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        contextFor('adminOnlyTwoPermissions', { role: 'owner' }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('never lets a user through, whatever permissions the request claims', () => {
    for (const handler of [
      'ownerScopedOrAdmin',
      'adminOnlyTwoPermissions',
    ] as const) {
      expect(() =>
        guard.canActivate(
          contextFor(handler, {
            role: 'user',
            permissions: ['menu.update', 'users.manage', 'users.read'],
          }),
        ),
      ).toThrow(ForbiddenException);
    }
  });
});
