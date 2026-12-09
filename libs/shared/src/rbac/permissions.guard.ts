import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AdminPermission,
  PermissionActor,
  isSuperAdmin,
  missingPermissions,
} from './admin-permissions';

export const REQUIRED_PERMISSIONS_KEY = 'requiredAdminPermissions';
export const OWNER_SCOPED_KEY = 'ownerScopedEndpoint';

/**
 * Permissions an `admin` must hold (all of them) to call the endpoint.
 * `super_admin` always passes; `user` never passes.
 */
export const RequirePermissions = (...permissions: AdminPermission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

/**
 * Lets `owner` call the endpoint without admin permissions. The service MUST
 * then restrict the operation to restaurants the owner owns.
 */
export const OwnerScoped = () => SetMetadata(OWNER_SCOPED_KEY, true);

/**
 * Enforces `RequirePermissions` metadata. Must run after the JWT guard so that
 * `request.user` carries `role` and `permissions` loaded from the database.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const required = this.reflector.getAllAndOverride<AdminPermission[]>(
      REQUIRED_PERMISSIONS_KEY,
      targets,
    );
    if (!required || required.length === 0) {
      return true;
    }

    const user = context.switchToHttp().getRequest()?.user as
      | PermissionActor
      | undefined;
    if (!user) {
      throw new ForbiddenException('Access Denied: Authentication required');
    }
    if (isSuperAdmin(user)) {
      return true;
    }

    const role = typeof user.role === 'string' ? user.role.trim() : '';
    if (role === 'owner') {
      const ownerScoped = this.reflector.getAllAndOverride<boolean>(
        OWNER_SCOPED_KEY,
        targets,
      );
      if (ownerScoped) {
        return true;
      }
      throw new ForbiddenException(
        'Access Denied: This action is not available to restaurant owners',
      );
    }
    if (role !== 'admin') {
      throw new ForbiddenException('Access Denied: Admin permission required');
    }

    const missing = missingPermissions(user, required);
    if (missing.length > 0) {
      throw new ForbiddenException(
        `Access Denied: Missing permission(s): [${missing.join(', ')}]`,
      );
    }
    return true;
  }
}
