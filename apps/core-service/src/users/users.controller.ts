// src/users/users.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserPermissionsDto } from './dto/update-user-permissions.dto';
import { SafeUserResponseDto, toSafeUser } from './dto/safe-user-response.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import {
  PermissionsGuard,
  RequirePermissions,
  hasPermission,
  isSuperAdmin,
} from '@shared/rbac';

/**
 * Roles an `admin` holding `users.manage` may create, assign or act on.
 * Admin and super_admin accounts are managed by super_admin only.
 */
const ADMIN_MANAGEABLE_ROLES: readonly string[] = ['user', 'owner'];

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  private callerOf(req: any): {
    id: string;
    role: string;
    permissions: string[];
  } {
    return {
      id: String(req?.user?.userId || req?.user?.sub || ''),
      role: req?.user?.role || 'user',
      permissions: Array.isArray(req?.user?.permissions)
        ? req.user.permissions
        : [],
    };
  }

  /**
   * An admin (not super_admin) may only act on user/owner accounts and only
   * assign the user/owner roles.
   */
  private assertAdminMayManage(
    caller: { role: string; permissions: string[] },
    targetRole: string | undefined,
    requestedRole?: string,
  ): void {
    if (isSuperAdmin(caller)) {
      return;
    }
    if (!ADMIN_MANAGEABLE_ROLES.includes(targetRole || 'user')) {
      throw new ForbiddenException(
        'Access Denied: Only super_admin can manage admin or super_admin accounts',
      );
    }
    if (
      requestedRole !== undefined &&
      !ADMIN_MANAGEABLE_ROLES.includes(requestedRole)
    ) {
      throw new ForbiddenException(
        'Access Denied: Only super_admin can assign the admin or super_admin role',
      );
    }
  }

  /**
   * Admin: Tạo user trực tiếp từ dashboard quản trị.
   * Admin (users.manage) chỉ tạo được user/owner; admin/super_admin do super_admin tạo.
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('users.manage')
  @Post()
  create(@Req() req: any, @Body() createUserDto: CreateUserDto) {
    const caller = this.callerOf(req);
    this.assertAdminMayManage(caller, 'user', createUserDto.role ?? 'user');
    return this.usersService.create(createUserDto);
  }

  /**
   * Admin: Lấy danh sách toàn bộ người dùng hệ thống (users.read).
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('users.read')
  @Get()
  findAll(@Query() query: any) {
    return this.usersService.findAll(query);
  }

  /**
   * User / Admin: Xem thông tin tài khoản.
   * Ai cũng xem được hồ sơ của chính mình; xem người khác cần users.read (chống IDOR).
   */
  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findOne(
    @Req() req: any,
    @Param('id') id: string,
  ): Promise<SafeUserResponseDto> {
    const caller = this.callerOf(req);
    if (caller.id !== id && !hasPermission(caller, 'users.read')) {
      throw new ForbiddenException(
        'Access Denied: You can only view your own profile',
      );
    }
    const user = await this.usersService.findOne(id);
    return toSafeUser(user);
  }

  /**
   * User / Admin: Cập nhật thông tin người dùng.
   * - Chính mình: user/owner không đổi được role/status (bị bỏ qua như trước);
   *   admin/super_admin không được tự đổi role/status của mình (403).
   * - Người khác: cần users.manage; admin chỉ tác động user/owner và chỉ gán user/owner.
   * - Permissions không đổi được ở đây (DTO không có trường này), chỉ qua PATCH :id/permissions.
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async update(
    @Req() req: any,
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
  ): Promise<SafeUserResponseDto> {
    const caller = this.callerOf(req);
    const isPrivilegedRole =
      caller.role === 'admin' || caller.role === 'super_admin';

    if (caller.id === id) {
      if (!isPrivilegedRole) {
        // Ngăn user thường tự nâng vai trò hoặc gỡ lệnh cấm (giữ hành vi cũ cho Web/Mobile)
        delete (updateUserDto as any).role;
        delete (updateUserDto as any).status;
      } else {
        const self = await this.usersService.findOne(id);
        const changesRole =
          updateUserDto.role !== undefined && updateUserDto.role !== self?.role;
        const changesStatus =
          updateUserDto.status !== undefined &&
          updateUserDto.status !== self?.status;
        if (changesRole || changesStatus) {
          throw new ForbiddenException(
            'Access Denied: You cannot change your own role or status',
          );
        }
      }
    } else {
      if (!hasPermission(caller, 'users.manage')) {
        throw new ForbiddenException(
          'Access Denied: You can only update your own account',
        );
      }
      if (!isSuperAdmin(caller)) {
        const targetUser = await this.usersService.findOne(id);
        this.assertAdminMayManage(caller, targetUser?.role, updateUserDto.role);
      }
    }

    const updated = await this.usersService.update(id, updateUserDto);
    return toSafeUser(updated);
  }

  /**
   * Super Admin: Cấp / thu hồi permission cho tài khoản admin.
   * Thay toàn bộ danh sách; [] = thu hồi hết. Có hiệu lực ở request kế tiếp.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('super_admin')
  @Patch(':id/permissions')
  async updatePermissions(
    @Param('id') id: string,
    @Body() dto: UpdateUserPermissionsDto,
  ): Promise<SafeUserResponseDto> {
    const updated = await this.usersService.setAdminPermissions(
      id,
      dto.permissions,
    );
    return toSafeUser(updated);
  }

  /**
   * Admin: Xóa tài khoản người dùng (users.manage).
   * Không ai tự xoá chính mình; admin chỉ xoá được user/owner.
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('users.manage')
  @Delete(':id')
  async remove(@Req() req: any, @Param('id') id: string) {
    const caller = this.callerOf(req);
    if (caller.id === id) {
      throw new ForbiddenException(
        'Access Denied: You cannot delete your own account',
      );
    }
    if (!isSuperAdmin(caller)) {
      const targetUser = await this.usersService.findOne(id);
      this.assertAdminMayManage(caller, targetUser?.role);
    }
    return this.usersService.remove(id);
  }
}
