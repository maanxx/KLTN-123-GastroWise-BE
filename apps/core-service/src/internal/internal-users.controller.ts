import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { InternalAuthGuard } from '@shared/guards/internal-auth.guard';
import { UsersService } from '../users/users.service';
import { effectivePermissions } from '@shared/rbac';

@Controller('internal/users')
@UseGuards(InternalAuthGuard)
export class InternalUsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get(':id/auth-status')
  async getAuthStatus(@Param('id') id: string) {
    const user = await this.usersService.findOne(id);
    return {
      userId: user._id ? user._id.toString() : id,
      status: user.status,
      role: user.role || 'user',
      // [RBAC] Planning authorizes admin actions with these permissions.
      permissions: effectivePermissions(user.role, (user as any).permissions),
    };
  }
}
