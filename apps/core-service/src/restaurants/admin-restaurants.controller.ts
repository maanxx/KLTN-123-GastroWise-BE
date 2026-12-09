import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import {
  OwnerScoped,
  PermissionsGuard,
  RequirePermissions,
} from '@shared/rbac';
import { RestaurantsService, RestaurantActor } from './restaurants.service';
import { QueryAdminRestaurantsDto } from './dto/query-admin-restaurants.dto';
import { QueryDishesDto } from './dto/query-dishes.dto';

/**
 * [RBAC] Admin Portal listings, separate from the public discovery API.
 * - super_admin / admin with the permission: all records (any status);
 * - owner: only its own restaurants and their dishes (enforced in the service).
 * The public GET /restaurants and GET /dishes are unchanged.
 */
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class AdminRestaurantsController {
  constructor(private readonly restaurantsService: RestaurantsService) {}

  private actorOf(req: any): RestaurantActor {
    return {
      userId: req?.user?.userId || req?.user?.sub,
      role: req?.user?.role || 'user',
      permissions: Array.isArray(req?.user?.permissions)
        ? req.user.permissions
        : [],
    };
  }

  @Roles('admin', 'owner')
  @RequirePermissions('restaurants.read')
  @OwnerScoped()
  @Get('restaurants')
  listRestaurants(@Query() query: QueryAdminRestaurantsDto, @Req() req: any) {
    return this.restaurantsService.findAdminRestaurants(
      query,
      this.actorOf(req),
    );
  }

  @Roles('admin', 'owner')
  @RequirePermissions('menu.read')
  @OwnerScoped()
  @Get('menu-items')
  listMenuItems(@Query() query: QueryDishesDto, @Req() req: any) {
    return this.restaurantsService.findAdminMenuItems(query, this.actorOf(req));
  }
}
