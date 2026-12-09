import {
  ADMIN_PERMISSIONS,
  effectivePermissions,
  hasPermission,
  isAdminPermission,
  missingPermissions,
  normalizePermissions,
} from './admin-permissions';

describe('RBAC admin permission catalog and inheritance', () => {
  it('contains the business permissions, each in module.action form, without duplicates', () => {
    expect(new Set(ADMIN_PERMISSIONS).size).toBe(ADMIN_PERMISSIONS.length);
    for (const permission of ADMIN_PERMISSIONS) {
      expect(permission).toMatch(/^[a-z_]+\.[a-z_]+$/);
    }
    expect(ADMIN_PERMISSIONS).toEqual(
      expect.arrayContaining([
        'restaurants.read',
        'restaurants.update',
        'restaurants.approve',
        'menu.read',
        'menu.create',
        'menu.update',
        'menu.delete',
        'reviews.read',
        'reviews.moderate',
        'users.read',
        'users.manage',
        'data_quality.preview',
        'data_quality.approve',
        'data_quality.reject',
      ]),
    );
  });

  it('does not make permission management itself grantable (no self-grant path)', () => {
    for (const permission of ADMIN_PERMISSIONS) {
      expect(permission).not.toMatch(/^(permissions|roles)\./);
    }
  });

  it('super_admin inherits every permission without a stored list', () => {
    for (const permission of ADMIN_PERMISSIONS) {
      expect(hasPermission({ role: 'super_admin' }, permission)).toBe(true);
      expect(
        hasPermission({ role: ' SUPER_ADMIN ', permissions: [] }, permission),
      ).toBe(true);
    }
  });

  it('admin holds exactly the stored permissions (default none)', () => {
    expect(hasPermission({ role: 'admin' }, 'users.read')).toBe(false);
    expect(
      hasPermission({ role: 'admin', permissions: [] }, 'users.read'),
    ).toBe(false);
    const admin = { role: 'admin', permissions: ['menu.read', 'users.read'] };
    expect(hasPermission(admin, 'menu.read')).toBe(true);
    expect(hasPermission(admin, 'users.read')).toBe(true);
    expect(hasPermission(admin, 'users.manage')).toBe(false);
    expect(hasPermission(admin, 'menu.update')).toBe(false);
  });

  it('a permission never implies another one (read does not grant write)', () => {
    const admin = { role: 'admin', permissions: ['restaurants.read'] };
    for (const permission of ADMIN_PERMISSIONS) {
      expect(hasPermission(admin, permission)).toBe(
        permission === 'restaurants.read',
      );
    }
  });

  it.each(['owner', 'user', '', undefined, null, 'restaurant_owner'])(
    'role %p holds no admin permission even if a list is stored',
    (role) => {
      const actor = { role, permissions: [...ADMIN_PERMISSIONS] };
      for (const permission of ADMIN_PERMISSIONS) {
        expect(hasPermission(actor as never, permission)).toBe(false);
      }
    },
  );

  it('fails closed for a missing actor', () => {
    expect(hasPermission(undefined, 'menu.read')).toBe(false);
    expect(hasPermission(null, 'menu.read')).toBe(false);
  });

  it('normalizes stored lists: drops unknown or malformed entries and duplicates, keeps catalog order', () => {
    expect(
      normalizePermissions([
        'users.manage',
        'menu.read',
        'menu.read',
        'permissions.manage',
        42,
        null,
        ' menu.update',
      ]),
    ).toEqual(['menu.read', 'users.manage']);
    expect(normalizePermissions('menu.read')).toEqual([]);
    expect(normalizePermissions(undefined)).toEqual([]);
    expect(isAdminPermission('menu.read')).toBe(true);
    expect(isAdminPermission('MENU.READ')).toBe(false);
  });

  it('effectivePermissions keeps the stored list only for admin', () => {
    expect(effectivePermissions('admin', ['menu.read', 'bogus'])).toEqual([
      'menu.read',
    ]);
    expect(effectivePermissions('super_admin', ['menu.read'])).toEqual([]);
    expect(effectivePermissions('owner', ['menu.read'])).toEqual([]);
    expect(effectivePermissions('user', ['menu.read'])).toEqual([]);
  });

  it('missingPermissions lists what an actor lacks', () => {
    expect(
      missingPermissions({ role: 'admin', permissions: ['menu.read'] }, [
        'menu.read',
        'menu.update',
      ]),
    ).toEqual(['menu.update']);
    expect(
      missingPermissions({ role: 'super_admin' }, ['menu.update']),
    ).toEqual([]);
  });
});
