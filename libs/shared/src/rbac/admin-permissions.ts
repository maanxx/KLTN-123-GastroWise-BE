/**
 * Granular admin permissions (module.action).
 *
 * Rules:
 * - `super_admin` implicitly holds every permission and is the only role that
 *   can grant or revoke them. Managing permissions is therefore NOT itself a
 *   grantable permission, so an admin can never grant anything to itself.
 * - `admin` holds exactly the permissions stored on its user document
 *   (default: none). Permissions stored on any other role are ignored.
 * - `owner` and `user` hold no admin permissions. Owner access to its own
 *   restaurants is granted per endpoint (see `OwnerScoped`) and enforced by
 *   ownership checks in the services.
 */
export const ADMIN_PERMISSIONS = [
  'restaurants.read',
  'restaurants.create',
  'restaurants.update',
  'restaurants.delete',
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
  'contacts.read',
  'contacts.manage',
  'itineraries.read',
  'itineraries.manage',
  'analytics.read',
  'system.maintenance',
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const ADMIN_PERMISSION_SET: ReadonlySet<string> = new Set(ADMIN_PERMISSIONS);

/** Minimal actor shape shared by Core and Planning request users. */
export interface PermissionActor {
  role?: string | null;
  permissions?: readonly string[] | null;
}

export function isAdminPermission(value: unknown): value is AdminPermission {
  return typeof value === 'string' && ADMIN_PERMISSION_SET.has(value);
}

function normalizeRole(role: unknown): string {
  return typeof role === 'string' ? role.trim().toLowerCase() : '';
}

/**
 * Keeps only known permissions, without duplicates, in catalog order.
 * Unknown or malformed entries are dropped (fail closed).
 */
export function normalizePermissions(raw: unknown): AdminPermission[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const present = new Set(raw.filter(isAdminPermission));
  return ADMIN_PERMISSIONS.filter((permission) => present.has(permission));
}

/**
 * Permissions that are actually in effect for a user document or actor:
 * the stored list for `admin`, nothing for every other role. (`super_admin`
 * is handled by `hasPermission`, it does not need a stored list.)
 */
export function effectivePermissions(
  role: unknown,
  storedPermissions: unknown,
): AdminPermission[] {
  return normalizeRole(role) === 'admin'
    ? normalizePermissions(storedPermissions)
    : [];
}

export function isSuperAdmin(actor?: PermissionActor | null): boolean {
  return normalizeRole(actor?.role) === 'super_admin';
}

export function hasPermission(
  actor: PermissionActor | null | undefined,
  permission: AdminPermission,
): boolean {
  if (!actor) {
    return false;
  }
  const role = normalizeRole(actor.role);
  if (role === 'super_admin') {
    return true;
  }
  if (role !== 'admin') {
    return false;
  }
  return effectivePermissions(role, actor.permissions).includes(permission);
}

export function missingPermissions(
  actor: PermissionActor | null | undefined,
  required: readonly AdminPermission[],
): AdminPermission[] {
  return required.filter((permission) => !hasPermission(actor, permission));
}
