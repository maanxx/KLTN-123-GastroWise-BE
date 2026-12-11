import { Controller, Get, UseGuards } from '@nestjs/common';
import { ADMIN_PERMISSIONS } from '@shared/rbac';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';

/**
 * [RBAC] Danh mục permission để Admin Portal hiển thị màn hình phân quyền.
 * Chỉ đọc; việc cấp quyền đi qua PATCH /users/:id/permissions (super_admin).
 */
@Controller('admin')
export class AdminPermissionsController {
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('permissions')
  getPermissionCatalog() {
    return { permissions: [...ADMIN_PERMISSIONS] };
  }
}
