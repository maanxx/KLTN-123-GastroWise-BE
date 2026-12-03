export enum UserRole {
  USER = 'user',
  OWNER = 'owner',
  ADMIN = 'admin',
  SUPER_ADMIN = 'super_admin',
  RESTAURANT_OWNER = 'restaurant_owner',
}

export const CANONICAL_USER_ROLES = [
  UserRole.USER,
  UserRole.OWNER,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
] as const;

export type CanonicalUserRole = (typeof CANONICAL_USER_ROLES)[number];
