import { ArrayMaxSize, ArrayUnique, IsArray, IsIn } from 'class-validator';
import { ADMIN_PERMISSIONS } from '@shared/rbac';

/**
 * Body of PATCH /users/:id/permissions (super_admin only).
 * Replaces the admin's whole permission list; `[]` revokes everything.
 */
export class UpdateUserPermissionsDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(ADMIN_PERMISSIONS.length)
  @IsIn(ADMIN_PERMISSIONS as unknown as string[], {
    each: true,
    message: `each permission must be one of: ${ADMIN_PERMISSIONS.join(', ')}`,
  })
  permissions: string[];
}
