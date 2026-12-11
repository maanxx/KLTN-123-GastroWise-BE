// src/restaurants/restaurants.controller.ts
import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Req,
  Res,
  UseInterceptors,
  UploadedFile,
  UseGuards,
  Optional,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { RestaurantsService } from './restaurants.service';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';
import { CreateMenuItemDto } from './dto/create-menu-item.dto';
import { UpdateMenuItemDto } from './dto/update-menu-item.dto';
import { ChatRestaurantDto } from './dto/chat-restaurant.dto';
import { ValidateRestaurantDataQualityDto } from './dto/validate-restaurant-data-quality.dto';
import { QueryRestaurantsDto } from './dto/query-restaurants.dto';
import { QueryDishesDto } from './dto/query-dishes.dto';
import { ReviewRestaurantDto } from './dto/review-restaurant.dto';
import { QueryReviewQueueDto } from './dto/query-review-queue.dto';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import {
  OwnerScoped,
  PermissionsGuard,
  RequirePermissions,
} from '@shared/rbac';
import type { RestaurantActor } from './restaurants.service';
import { parseValidCoordinatePair } from '@shared/utils/geo.utils';
import {
  MAX_FOOD_IMAGE_BYTES,
  isAllowedFoodImageMime,
} from './ai-integration.util';

@Controller('restaurants')
export class RestaurantsController {
  constructor(
    private readonly restaurantsService: RestaurantsService,
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  private extractActor(req: any): RestaurantActor {
    return {
      userId: req?.user?.userId || req?.user?.sub,
      role: req?.user?.role || 'user',
      // [RBAC] Loaded from the database by JwtStrategy on every request.
      permissions: Array.isArray(req?.user?.permissions)
        ? req.user.permissions
        : [],
    };
  }

  /**
   * Cryptographically verifies an optional Bearer JWT for public discovery/chat
   * personalization endpoints. Never trusts unverified Base64-decoded payloads.
   */
  private extractVerifiedUserId(req: any): string | undefined {
    const authenticatedId = req?.user?.userId || req?.user?.sub;
    if (typeof authenticatedId === 'string' && authenticatedId.trim()) {
      return authenticatedId.trim();
    }

    const authHeader = req?.headers?.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return undefined;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const secret = process.env.JWT_SECRET;
    if (!token || !secret || !this.jwtService) {
      return undefined;
    }

    try {
      const payload = this.jwtService.verify<{ sub?: string }>(token, {
        secret,
        issuer: 'gastrowise-auth',
        audience: 'gastrowise-api',
      });
      return typeof payload?.sub === 'string' && payload.sub.trim()
        ? payload.sub.trim()
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * [TASK-SEC-02] Thêm quán mới (Yêu cầu quyền Admin hoặc Owner)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin', 'owner')
  @RequirePermissions('restaurants.create')
  @OwnerScoped()
  @Post()
  create(@Req() req: any, @Body() createRestaurantDto: CreateRestaurantDto) {
    return this.restaurantsService.create(
      createRestaurantDto,
      this.extractActor(req),
    );
  }

  // API Tìm kiếm bằng hình ảnh (Công khai cho người dùng khám phá)
  @Post('search-by-image')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FOOD_IMAGE_BYTES, files: 1 },
      fileFilter: (_req, file, callback) => {
        if (!isAllowedFoodImageMime(file.mimetype)) {
          return callback(
            new BadRequestException(
              'Định dạng ảnh không được hỗ trợ (chỉ nhận JPEG, PNG, WEBP)',
            ),
            false,
          );
        }
        callback(null, true);
      },
    }),
  )
  async searchByImage(@UploadedFile() file: Express.Multer.File) {
    return this.restaurantsService.searchByImage(file);
  }

  /**
   * [Phase 2 - TASK-P0-01] GeoJSON 2dsphere Nearby Search
   * GET /restaurants/nearby?lat=10.7769&lon=106.7009&radiusKm=5&limit=20
   */
  @Get('nearby')
  findNearby(
    @Query('lat') lat: number,
    @Query('lon') lon: number,
    @Query('lng') lng: number,
    @Query('radiusKm') radiusKm: number,
    @Query('limit') limit: number,
    @Query('tags') tags?: string,
    @Query('search') search?: string,
  ) {
    const effectiveLon = lon !== undefined && lon !== null ? lon : lng;
    const center = parseValidCoordinatePair(lat, effectiveLon);
    if (!center) {
      throw new BadRequestException(
        'Valid non-zero lat and lon/lng query parameters are required for nearby search',
      );
    }
    return this.restaurantsService.findNearby(
      center.lat,
      center.lon,
      Number(radiusKm) || 5,
      Number(limit) || 20,
      tags,
      search,
    );
  }

  /**
   * Public list. [M13.3] Anonymous and regular users only see open, reviewed
   * restaurants; a verified admin may pass status=all|open|closed|pending.
   */
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  findAll(@Query() query: QueryRestaurantsDto, @Req() req?: any) {
    return this.restaurantsService.findAll(
      query.page,
      query.limit,
      query.sortBy,
      query.order,
      query.rating,
      query.openNow,
      query.userLat,
      query.userLon,
      query.search,
      query.city,
      query.tags,
      {
        district: query.district,
        area: query.area,
        cuisine: query.cuisine,
        category: query.category,
        minPrice: query.minPrice,
        maxPrice: query.maxPrice,
        minRating: query.minRating,
        status: query.status,
      },
      req?.user ? this.extractActor(req) : undefined,
    );
  }

  private applyLegacyMenuHeaders(
    res: Response | undefined,
    meta: {
      totalCount: number;
      limit: number;
      isTruncated: boolean;
      successorEndpoint: string;
    },
  ) {
    if (!res || typeof res.setHeader !== 'function') {
      return;
    }
    res.setHeader('X-Legacy-Endpoint', 'true');
    res.setHeader('Deprecation', 'true');
    res.setHeader(
      'Link',
      `<${meta.successorEndpoint}>; rel="successor-version"`,
    );
    res.setHeader('X-Total-Count', String(meta.totalCount));
    res.setHeader('X-Result-Limit', String(meta.limit));
    res.setHeader('X-Result-Truncated', String(meta.isTruncated));
    if (meta.isTruncated) {
      res.setHeader(
        'Warning',
        `299 - "Legacy menu response truncated at ${meta.limit} items (${meta.totalCount} total). Migrate to ${meta.successorEndpoint} for paginated results."`,
      );
    }
  }

  @Get('menu/all')
  async getAllMenuItems(
    @Query('search') search?: string,
    @Query('restaurantId') restaurantId?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.restaurantsService.getAllMenuItemsWithMeta(
      search,
      restaurantId,
    );
    this.applyLegacyMenuHeaders(res, result);
    return result.items;
  }

  @Get(':id/menu')
  async getMenu(
    @Param('id') id: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.restaurantsService.getMenuWithMeta(id);
    this.applyLegacyMenuHeaders(res, result);
    return result.items;
  }

  /**
   * [M10.5] List dishes belonging to a restaurant with pagination, search, price & tag filters
   * GET /api/v1/restaurants/:id/dishes
   */
  @Get(':id/dishes')
  getRestaurantDishes(
    @Param('id') id: string,
    @Query() query: QueryDishesDto,
  ) {
    return this.restaurantsService.findDishesByRestaurant(id, query);
  }

  /**
   * [TASK-SEC-02] Thêm món ăn vào thực đơn quán (Admin hoặc Owner)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin', 'owner')
  @RequirePermissions('menu.create')
  @OwnerScoped()
  @Post(':id/menu')
  createMenuItem(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: CreateMenuItemDto,
  ) {
    return this.restaurantsService.createMenuItem(
      id,
      dto,
      this.extractActor(req),
    );
  }

  /**
   * [TASK-SEC-02] Sửa món ăn trong thực đơn (Admin hoặc Owner)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin', 'owner')
  @RequirePermissions('menu.update')
  @OwnerScoped()
  @Patch('menu/:menuId')
  updateMenuItem(
    @Req() req: any,
    @Param('menuId') menuId: string,
    @Body() dto: UpdateMenuItemDto,
  ) {
    return this.restaurantsService.updateMenuItem(
      menuId,
      dto,
      this.extractActor(req),
    );
  }

  /**
   * [TASK-SEC-02] Xóa món ăn khỏi thực đơn (Admin hoặc Owner)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin', 'owner')
  @RequirePermissions('menu.delete')
  @OwnerScoped()
  @Delete('menu/:menuId')
  deleteMenuItem(@Req() req: any, @Param('menuId') menuId: string) {
    return this.restaurantsService.deleteMenuItem(
      menuId,
      this.extractActor(req),
    );
  }

  @Get('weather-recommend')
  getWeatherRecommendation(
    @Query('lat') lat?: string,
    @Query('lon') lon?: string,
  ) {
    return this.restaurantsService.getWeatherRecommendation(lat, lon);
  }

  /**
   * [TASK-P2-01 & TASK-P2-02] Gợi ý nhà hàng thông minh đa tầng kết hợp Taste DNA,
   * Collaborative Filtering, Thời tiết & Khoảng cách GPS.
   * GET /restaurants/recommended?lat=10.7769&lon=106.7009&limit=10
   */
  @Get('recommended')
  getPersonalizedRecommendations(
    @Req() req: any,
    @Query('lat') lat?: string,
    @Query('lon') lon?: string,
    @Query('lng') lng?: string,
    @Query('maxPrice') maxPrice?: number,
    @Query('limit') limit?: number,
  ) {
    const userId = this.extractVerifiedUserId(req);

    const effectiveLon = lon !== undefined && lon !== null ? lon : lng;
    return this.restaurantsService.getPersonalizedRecommendations(
      userId,
      lat,
      effectiveLon,
      maxPrice,
      limit || 10,
    );
  }

  /**
   * [TASK-P2-02 & TASK-SEC-02] Kích hoạt đồng bộ ma trận tương tác sang AI microservice để huấn luyện lại SVD
   * POST /restaurants/recommender/sync-cf (Chỉ Quản trị viên Admin)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('system.maintenance')
  @Post('recommender/sync-cf')
  syncInteractionsToAi() {
    return this.restaurantsService.syncInteractionsToAi();
  }

  /**
   * [M10.3] Dry-run restaurant data quality validation & normalization preview (Admin only)
   * POST /restaurants/data-quality/validate
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('data_quality.preview')
  @Post('data-quality/validate')
  validateDataQuality(@Body() dto: ValidateRestaurantDataQualityDto) {
    return this.restaurantsService.validateDataQuality(dto);
  }

  /**
   * [M13.3] Restaurants awaiting admin review (quarantined imports, owner submissions).
   * GET /restaurants/admin/review-queue?page=1&limit=20
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('data_quality.preview')
  @Get('admin/review-queue')
  getReviewQueue(@Query() query: QueryReviewQueueDto) {
    return this.restaurantsService.getReviewQueue(query.page, query.limit);
  }

  /**
   * [M13.3] Approve or reject a restaurant awaiting review (admin, super_admin).
   * PATCH /restaurants/:id/review  { decision: 'approve' | 'reject', note? }
   */
  // [RBAC] approve -> data_quality.approve, reject -> data_quality.reject:
  // checked in RestaurantsService.reviewRestaurant (depends on the body).
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Patch(':id/review')
  reviewRestaurant(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: ReviewRestaurantDto,
  ) {
    return this.restaurantsService.reviewRestaurant(
      id,
      dto.decision,
      dto.note,
      this.extractActor(req),
    );
  }

  /**
   * [M13.3] Review decisions recorded for a restaurant.
   * GET /restaurants/:id/review-history
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('data_quality.preview')
  @Get(':id/review-history')
  getReviewHistory(@Param('id') id: string) {
    return this.restaurantsService.getReviewHistory(id);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  findOne(@Param('id') id: string, @Req() req?: any) {
    return this.restaurantsService.findOne(
      id,
      req?.user ? this.extractActor(req) : undefined,
    );
  }

  /**
   * [TASK-SEC-02] Cập nhật thông tin quán ăn (Admin hoặc Owner)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin', 'owner')
  @RequirePermissions('restaurants.update')
  @OwnerScoped()
  @Patch(':id')
  update(
    @Req() req: any,
    @Param('id') id: string,
    @Body() updateRestaurantDto: UpdateRestaurantDto,
  ) {
    return this.restaurantsService.update(
      id,
      updateRestaurantDto,
      this.extractActor(req),
    );
  }

  /**
   * [TASK-SEC-02] Xóa quán ăn (Chỉ Admin)
   */
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('admin')
  @RequirePermissions('restaurants.delete')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.restaurantsService.remove(id);
  }

  @Post('chat')
  async chat(@Req() req: any, @Body() body: ChatRestaurantDto) {
    const userId = this.extractVerifiedUserId(req);
    return this.restaurantsService.chatWithAI(
      body.message,
      body.userLat,
      body.userLon,
      userId,
    );
  }
}
