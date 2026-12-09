import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CreateRestaurantDto } from './dto/create-restaurant.dto';
import { UpdateRestaurantDto } from './dto/update-restaurant.dto';
import { InjectModel } from '@nestjs/mongoose';
import { Restaurant, RestaurantDocument } from './schemas/restaurant.schema';
import { MenuItem, MenuItemDocument } from './schemas/menu-item.schema';
import { Review, ReviewDocument } from '../reviews/schemas/review.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { FavoriteCollection } from '../favorites/schemas/favorite-collection.schema';
import { AuditLog } from '../users/schemas/audit-log.schema';
import { Model, Types } from 'mongoose';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import FormData from 'form-data';
import {
  AI_TIMEOUT_MS,
  AiPredictFoodResponse,
  AiWeatherResponse,
  MAX_FOOD_IMAGE_BYTES,
  describeAiError,
  isAllowedFoodImageMime,
  toAiClientException,
} from './ai-integration.util';
import { TasteDnaService } from '../taste-dna/taste-dna.service';
import { InteractionsService } from '../interactions/interactions.service';
import {
  extractValidGeoPoint,
  isValidGeoJsonPoint,
  parseValidCoordinatePair,
  toGeoJsonPoint,
} from '@shared/utils/geo.utils';
import {
  formatRestaurantTagsString,
  normalizeRestaurantRating,
  normalizeRestaurantTags,
  parseRestaurantPriceVnd,
} from '@shared/utils/restaurant-normalizer.util';
import {
  buildDataQualityReport,
  buildRecordReviewDecisions,
  DUPLICATE_LOOKUP_PROJECTION,
  evaluateRestaurantDataQuality,
  ExistingRestaurantSnapshot,
  fetchTargetedMatchingRestaurants,
  IngestionValidationError,
  NormalizedRestaurantCandidate,
  SUSPECTED_DUPLICATE_RADIUS_METERS,
} from '@shared/ingestion';
import { ValidateRestaurantDataQualityDto } from './dto/validate-restaurant-data-quality.dto';
import {
  isUnverifiedRestaurant,
  publicVisibilityFilter,
  withPublicVisibility,
} from './restaurant-visibility';
import { QueryDishesDto } from './dto/query-dishes.dto';
import { QueryAdminRestaurantsDto } from './dto/query-admin-restaurants.dto';
import { AdminPermission, hasPermission } from '@shared/rbac';

/** Authenticated caller as seen by the restaurant service (RBAC-aware). */
export type RestaurantActor = {
  userId?: string;
  role?: string;
  permissions?: string[];
};
import {
  MAX_RECOMMENDATION_BUDGET_VND,
  QueryFoodRecommendationsDto,
} from './dto/query-food-recommendations.dto';
import {
  DEFAULT_FOOD_RECOMMENDATION_WEIGHTS,
  extractPreferenceTerms,
  extractValidatedAiScores,
  rankFoodRecommendations,
} from './food-recommendation.ranker';

export interface RestaurantListExtraFilters {
  district?: string;
  area?: string;
  cuisine?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  status?: 'open' | 'closed' | 'pending' | 'all';
}

export const OWNER_SUBMISSION_REVIEW_REASON = 'OWNER_SUBMISSION_PENDING_REVIEW';
/** [RBAC] Admin created a restaurant without `restaurants.approve`. */
export const ADMIN_UNAPPROVED_SUBMISSION_REASON =
  'ADMIN_SUBMISSION_PENDING_APPROVAL';

/** [RBAC] Fields that publish, verify or feature a restaurant (`restaurants.approve`). */
const RESTAURANT_APPROVAL_FIELDS = [
  'status',
  'isVerified',
  'isFeatured',
] as const;
export const ADMIN_REJECTED_REASON = 'REJECTED_BY_ADMIN';

/**
 * Returns the first non-blank image URL, or '' when there is no real image.
 * Never substitute a stock/placeholder photo: clients render their own UI fallback.
 */
export function firstRealImageUrl(...candidates: unknown[]): string {
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export const RESTAURANT_REVIEW_AUDIT_ACTIONS = {
  approve: 'RESTAURANT_REVIEW_APPROVE',
  reject: 'RESTAURANT_REVIEW_REJECT',
} as const;
const REVIEW_QUEUE_FILTER = {
  $or: [{ requiresManualReview: true }, { status: 'pending' }],
};
const REVIEW_QUEUE_PROJECTION =
  '_id tenQuan diaChi giaCa gioMoCua contactPhone avatarUrl tags status requiresManualReview quarantineReason reviewStatus externalSource externalSourceId ingestionBatchId ownerId lat lon location createdAt updatedAt';
const DUPLICATE_LOOKUP_CHUNK_SIZE = 50;
const DUPLICATE_LOOKUP_DOCS_PER_CANDIDATE = 20;
const EARTH_RADIUS_METERS_FOR_SPHERE = 6378100;

const MAX_PAGE_LIMIT = 100;
const MAX_PAGE_NUMBER = 1000;
const MAX_MANUAL_SCAN_LIMIT = 500;
const MAX_MENU_LEGACY_LIMIT = 200;
const MAX_RECOMMENDATION_CANDIDATES = 200;
const MAX_RECOMMENDATION_DISH_SEED_LIMIT = 200;
const RESTAURANT_PUBLIC_PROJECTION =
  '-ingestionBatchId -ingestionRevision -ingestionPostDigest -normalizedNameAddressKey -ownerId';
const DISH_PUBLIC_PROJECTION =
  '-externalSource -externalSourceId -ingestionBatchId -sourceMetadata -_ingestionContentDigest';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class RestaurantsService {
  private readonly logger = new Logger(RestaurantsService.name);
  private readonly aiBaseUrl: string;
  private readonly internalAiKey: string;

  constructor(
    @InjectModel(Restaurant.name)
    private restaurantModel: Model<RestaurantDocument>,
    @InjectModel(MenuItem.name)
    private menuItemModel: Model<MenuItemDocument>,
    private readonly httpService: HttpService,
    @Optional()
    private readonly tasteDnaService?: TasteDnaService,
    @Optional()
    private readonly interactionsService?: InteractionsService,
    @Optional()
    @InjectModel(Review.name)
    private readonly reviewModel?: Model<ReviewDocument>,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<UserDocument>,
    @Optional()
    @InjectModel(FavoriteCollection.name)
    private readonly favoriteCollectionModel?: Model<FavoriteCollection>,
    @Optional()
    @InjectModel(AuditLog.name)
    private readonly auditLogModel?: Model<AuditLog>,
  ) {
    this.aiBaseUrl = process.env.AI_SERVICE_URL || 'http://127.0.0.1:5000';
    const key = process.env.INTERNAL_AI_KEY;
    if (!key) {
      throw new Error(
        'Missing mandatory security configuration: INTERNAL_AI_KEY must be set in environment variables',
      );
    }
    this.internalAiKey = key;
  }

  /**
   * Fail-closed restaurant ownership check for `owner` mutations.
   * - `super_admin`, and `admin` holding `permission`, may act on any restaurant.
   * - An `admin` without `permission` is refused (defence in depth behind the guard).
   * - Other actors require BOTH a non-empty actor userId and a matching restaurant.ownerId.
   */
  private assertRestaurantOwnership(
    restaurant: { ownerId?: unknown } | null | undefined,
    actor: RestaurantActor | undefined,
    permission: AdminPermission,
  ): void {
    if (!actor) {
      return;
    }
    const normalizedRole =
      typeof actor.role === 'string' ? actor.role.trim().toLowerCase() : '';
    if (normalizedRole === 'admin' || normalizedRole === 'super_admin') {
      if (hasPermission(actor, permission)) {
        return;
      }
      throw new ForbiddenException(
        `Access Denied: Missing permission(s): [${permission}]`,
      );
    }

    const normalizedActorId =
      typeof actor.userId === 'string' ? actor.userId.trim() : '';
    if (!normalizedActorId) {
      throw new ForbiddenException(
        'Access Denied: Missing authenticated actor identity.',
      );
    }

    const rawOwnerId = restaurant?.ownerId;
    const normalizedOwnerId =
      rawOwnerId !== undefined && rawOwnerId !== null
        ? String(rawOwnerId).trim()
        : '';
    if (!normalizedOwnerId) {
      throw new ForbiddenException(
        'Access Denied: Restaurant ownership cannot be verified.',
      );
    }

    if (normalizedOwnerId !== normalizedActorId) {
      throw new ForbiddenException(
        'Access Denied: You do not own this restaurant.',
      );
    }
  }

  async getMenuWithMeta(idOrSlug: string) {
    const restaurant = await this.findOne(idOrSlug);
    const filter = { restaurantId: restaurant._id };
    const menuCursor = this.menuItemModel.find(filter);
    const projectedMenuCursor =
      typeof menuCursor.select === 'function'
        ? menuCursor.select(DISH_PUBLIC_PROJECTION)
        : menuCursor;
    const [dbCount, fetched] = await Promise.all([
      this.menuItemModel.countDocuments(filter).exec(),
      projectedMenuCursor
        .sort({ isFeatured: -1, createdAt: -1 })
        .limit(MAX_MENU_LEGACY_LIMIT + 1)
        .exec(),
    ]);

    const items = fetched.slice(0, MAX_MENU_LEGACY_LIMIT);
    const totalCount = Math.max(dbCount, fetched.length);
    const isTruncated =
      fetched.length > MAX_MENU_LEGACY_LIMIT || dbCount > MAX_MENU_LEGACY_LIMIT;

    return {
      items,
      totalCount,
      limit: MAX_MENU_LEGACY_LIMIT,
      isTruncated,
      successorEndpoint: `/api/v1/restaurants/${String(restaurant._id)}/dishes`,
    };
  }

  async getMenu(idOrSlug: string) {
    const { items } = await this.getMenuWithMeta(idOrSlug);
    return items;
  }

  async getAllMenuItemsWithMeta(search?: string, restaurantId?: string) {
    const filter: any = {};
    if (restaurantId && restaurantId !== 'all') {
      if (Types.ObjectId.isValid(restaurantId)) {
        filter.restaurantId = new Types.ObjectId(restaurantId);
      }
    }
    if (search) {
      filter.name = { $regex: escapeRegex(search.trim()), $options: 'i' };
    }
    const allMenuCursor = this.menuItemModel.find(filter);
    const projectedAllMenuCursor =
      typeof allMenuCursor.select === 'function'
        ? allMenuCursor.select(DISH_PUBLIC_PROJECTION)
        : allMenuCursor;
    const [dbCount, fetched] = await Promise.all([
      this.menuItemModel.countDocuments(filter).exec(),
      projectedAllMenuCursor
        .populate('restaurantId', 'tenQuan diaChi')
        .sort({ isFeatured: -1, createdAt: -1 })
        .limit(MAX_MENU_LEGACY_LIMIT + 1)
        .exec(),
    ]);

    const items = fetched.slice(0, MAX_MENU_LEGACY_LIMIT);
    const totalCount = Math.max(dbCount, fetched.length);
    const isTruncated =
      fetched.length > MAX_MENU_LEGACY_LIMIT || dbCount > MAX_MENU_LEGACY_LIMIT;

    return {
      items,
      totalCount,
      limit: MAX_MENU_LEGACY_LIMIT,
      isTruncated,
      successorEndpoint: '/api/v1/dishes',
    };
  }

  async getAllMenuItems(search?: string, restaurantId?: string) {
    const { items } = await this.getAllMenuItemsWithMeta(search, restaurantId);
    return items;
  }

  private mapDishToDTO(raw: any) {
    const d = raw?.toObject ? raw.toObject() : raw;
    const populatedRest =
      d.restaurantId &&
      typeof d.restaurantId === 'object' &&
      !(d.restaurantId instanceof Types.ObjectId) &&
      '_id' in d.restaurantId &&
      ('tenQuan' in d.restaurantId || 'diaChi' in d.restaurantId)
        ? d.restaurantId
        : null;
    const restaurantIdStr = populatedRest
      ? String(populatedRest._id)
      : d.restaurantId
        ? String(d.restaurantId)
        : null;

    return {
      id: d._id ? String(d._id) : d.id,
      _id: d._id ? String(d._id) : d.id,
      restaurantId: restaurantIdStr,
      ...(populatedRest
        ? {
            restaurant: {
              id: String(populatedRest._id),
              tenQuan: populatedRest.tenQuan,
              diaChi: populatedRest.diaChi,
              lat: populatedRest.lat,
              lon: populatedRest.lon,
              location: populatedRest.location ?? null,
            },
          }
        : {}),
      name: d.name,
      description: d.description || '',
      price: typeof d.price === 'number' ? d.price : Number(d.price) || 0,
      image: d.image || '',
      isVegetarian: Boolean(d.isVegetarian),
      calories: d.calories ?? null,
      tags: Array.isArray(d.tags) ? d.tags : [],
      isAvailable: d.isAvailable !== false,
      isFeatured: Boolean(d.isFeatured),
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    };
  }

  /**
   * @param restaurantScope [RBAC] Optional. When set (owner listing via
   *   GET /admin/menu-items), only dishes of these restaurants are returned.
   *   The public GET /dishes never passes it, so its behaviour is unchanged.
   */
  async findDishes(
    query: QueryDishesDto = {},
    restaurantScope?: Types.ObjectId[],
  ) {
    const pageNum = Math.max(
      1,
      Math.min(MAX_PAGE_NUMBER, Math.floor(Number(query.page) || 1)),
    );
    const limitNum = Math.max(
      1,
      Math.min(MAX_PAGE_LIMIT, Math.floor(Number(query.limit) || 20)),
    );
    const skip = (pageNum - 1) * limitNum;

    if (
      query.minPrice !== undefined &&
      query.maxPrice !== undefined &&
      Number(query.minPrice) > Number(query.maxPrice)
    ) {
      throw new BadRequestException(
        'minPrice cannot be greater than maxPrice.',
      );
    }

    const andConditions: Array<Record<string, unknown>> = [];

    if (query.restaurantId && query.restaurantId !== 'all') {
      if (
        !Types.ObjectId.isValid(query.restaurantId) ||
        !/^[0-9a-fA-F]{24}$/.test(query.restaurantId)
      ) {
        throw new BadRequestException(
          `Invalid restaurantId "${query.restaurantId}". Expected a 24-character hex ObjectId.`,
        );
      }
      andConditions.push({
        restaurantId: new Types.ObjectId(query.restaurantId),
      });
    }
    if (restaurantScope) {
      andConditions.push({ restaurantId: { $in: restaurantScope } });
    }

    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      const priceRange: Record<string, number> = {};
      if (query.minPrice !== undefined) priceRange.$gte = Number(query.minPrice);
      if (query.maxPrice !== undefined) priceRange.$lte = Number(query.maxPrice);
      andConditions.push({ price: priceRange });
    }

    // Both `category` and `tag` map onto MenuItem.tags with explicit AND semantics
    // so providing both filters narrows results to dishes matching BOTH tags.
    const categoryVal = (query.category || '').trim();
    if (categoryVal && categoryVal !== 'all') {
      andConditions.push({
        tags: { $regex: new RegExp(escapeRegex(categoryVal), 'i') },
      });
    }

    const tagVal = (query.tag || '').trim();
    if (tagVal && tagVal !== 'all') {
      andConditions.push({
        tags: { $regex: new RegExp(escapeRegex(tagVal), 'i') },
      });
    }

    if (query.isAvailable === 'true') {
      andConditions.push({ isAvailable: true });
    } else if (query.isAvailable === 'false') {
      andConditions.push({ isAvailable: false });
    }

    if (query.isVegetarian === 'true') {
      andConditions.push({ isVegetarian: true });
    } else if (query.isVegetarian === 'false') {
      andConditions.push({ isVegetarian: false });
    }

    if (query.search && query.search.trim().length > 0) {
      const safeSearch = escapeRegex(query.search.trim());
      andConditions.push({
        $or: [
          { name: { $regex: safeSearch, $options: 'i' } },
          { description: { $regex: safeSearch, $options: 'i' } },
          { tags: { $regex: safeSearch, $options: 'i' } },
        ],
      });
    }

    const filter: Record<string, unknown> =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
          ? andConditions[0]
          : { $and: andConditions };

    const sortDir = query.order === 'asc' ? 1 : -1;
    const sortMap: Record<string, Record<string, 1 | -1>> = {
      price: { price: sortDir, _id: 1 },
      name: { name: sortDir, _id: 1 },
      createdAt: { createdAt: sortDir, _id: 1 },
      isFeatured: { isFeatured: -1, createdAt: -1 },
    };
    const sortSpec =
      (query.sortBy && sortMap[query.sortBy]) || sortMap.isFeatured;

    const dishCursor = this.menuItemModel.find(filter);
    const projectedDishCursor =
      typeof dishCursor.select === 'function'
        ? dishCursor.select(DISH_PUBLIC_PROJECTION)
        : dishCursor;

    const [total, rawItems] = await Promise.all([
      this.menuItemModel.countDocuments(filter).exec(),
      projectedDishCursor
        .populate('restaurantId', 'tenQuan diaChi lat lon location')
        .sort(sortSpec)
        .skip(skip)
        .limit(limitNum)
        .lean()
        .exec(),
    ]);

    const totalPages = Math.ceil(total / limitNum);
    return {
      data: rawItems.map((item) => this.mapDishToDTO(item)),
      meta: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages,
      },
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
    };
  }

  async findDishesByRestaurant(idOrSlug: string, query: QueryDishesDto = {}) {
    const restaurant = await this.findOne(idOrSlug);
    return this.findDishes({
      ...query,
      restaurantId: String(restaurant._id),
    });
  }

  async findDishById(id: string) {
    if (!id || !Types.ObjectId.isValid(id) || !/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new BadRequestException(
        `Invalid dish ID "${id}". Expected a 24-character hex ObjectId.`,
      );
    }

    const dishFindById = this.menuItemModel.findById(id);
    const projectedDishById =
      typeof dishFindById.select === 'function'
        ? dishFindById.select(DISH_PUBLIC_PROJECTION)
        : dishFindById;

    const dish = await projectedDishById
      .populate('restaurantId', 'tenQuan diaChi lat lon location')
      .lean()
      .exec();

    if (!dish) {
      throw new NotFoundException(`Dish with ID "${id}" not found`);
    }

    return this.mapDishToDTO(dish);
  }

  async createMenuItem(
    restaurantId: string,
    dto: any,
    actor?: RestaurantActor,
  ) {
    let targetRest: any = null;
    if (restaurantId && Types.ObjectId.isValid(restaurantId)) {
      targetRest = await this.restaurantModel
        .findById(restaurantId)
        .lean()
        .exec();
    } else if (restaurantId) {
      targetRest = await this.restaurantModel
        .findOne({ slug: restaurantId })
        .lean()
        .exec();
    }

    if (!targetRest) {
      throw new NotFoundException(
        `Không tìm thấy nhà hàng "${restaurantId}" để thêm món ăn.`,
      );
    }

    this.assertRestaurantOwnership(targetRest, actor, 'menu.create');

    const item = new this.menuItemModel({
      restaurantId: new Types.ObjectId(String(targetRest._id)),
      name: dto.name,
      description: dto.description || '',
      price: Number(dto.price) || 0,
      image: firstRealImageUrl(dto.image),
      isVegetarian: Boolean(dto.isVegetarian),
      tags: dto.tags || [],
    });
    return item.save();
  }

  async updateMenuItem(menuId: string, dto: any, actor?: RestaurantActor) {
    if (!menuId || !Types.ObjectId.isValid(menuId)) {
      throw new NotFoundException(`ID món ăn "${menuId}" không hợp lệ.`);
    }
    const existingItem = await this.menuItemModel.findById(menuId).lean().exec();
    if (!existingItem) {
      throw new NotFoundException(`Không tìm thấy món ăn với ID "${menuId}".`);
    }
    if (actor) {
      const parentRestaurant = await this.restaurantModel
        .findById(existingItem.restaurantId)
        .lean()
        .exec();
      this.assertRestaurantOwnership(parentRestaurant, actor, 'menu.update');
    }
    return this.menuItemModel
      .findByIdAndUpdate(menuId, dto, { new: true, runValidators: true })
      .exec();
  }

  async deleteMenuItem(menuId: string, actor?: RestaurantActor) {
    if (!menuId || !Types.ObjectId.isValid(menuId)) {
      throw new NotFoundException(`ID món ăn "${menuId}" không hợp lệ.`);
    }
    const existingItem = await this.menuItemModel.findById(menuId).lean().exec();
    if (!existingItem) {
      throw new NotFoundException(`Không tìm thấy món ăn với ID "${menuId}".`);
    }
    if (actor) {
      const parentRestaurant = await this.restaurantModel
        .findById(existingItem.restaurantId)
        .lean()
        .exec();
      this.assertRestaurantOwnership(parentRestaurant, actor, 'menu.delete');
    }
    return this.menuItemModel.findByIdAndDelete(menuId).exec();
  }

  async create(
    createRestaurantDto: any,
    actor?: RestaurantActor,
  ): Promise<RestaurantDocument> {
    const restaurantData: any = {
      ...createRestaurantDto,
      ...(createRestaurantDto.moTa && !createRestaurantDto.description
        ? { description: createRestaurantDto.moTa }
        : {}),
    };

    const createActorRole = actor?.role?.trim().toLowerCase();
    if (actor && createActorRole !== 'admin' && createActorRole !== 'super_admin') {
      const actorId =
        typeof actor.userId === 'string' ? actor.userId.trim() : '';
      if (!actorId || !Types.ObjectId.isValid(actorId)) {
        throw new ForbiddenException(
          'Access Denied: Valid authenticated owner identity is required.',
        );
      }
      restaurantData.ownerId = new Types.ObjectId(actorId);
      delete restaurantData.isVerified;
      delete restaurantData.isFeatured;
      // [M13.3] Owner submissions are unverified until an admin approves them.
      restaurantData.status = 'pending';
      restaurantData.requiresManualReview = true;
      restaurantData.quarantineReason = OWNER_SUBMISSION_REVIEW_REASON;
    } else if (actor && !hasPermission(actor, 'restaurants.approve')) {
      // [RBAC] Admin có restaurants.create nhưng không có restaurants.approve:
      // quán mới phải chờ người có quyền duyệt, không tự công bố/xác minh.
      delete restaurantData.isVerified;
      delete restaurantData.isFeatured;
      restaurantData.status = 'pending';
      restaurantData.requiresManualReview = true;
      restaurantData.quarantineReason = ADMIN_UNAPPROVED_SUBMISSION_REASON;
    }

    const hasLat =
      createRestaurantDto.lat !== undefined && createRestaurantDto.lat !== null;
    const hasLon =
      createRestaurantDto.lon !== undefined && createRestaurantDto.lon !== null;
    const hasLocation = createRestaurantDto.location !== undefined;

    if (hasLocation) {
      if (createRestaurantDto.location === null) {
        restaurantData.location = null;
        if (!hasLat && !hasLon) {
          delete restaurantData.lat;
          delete restaurantData.lon;
        }
      } else {
        if (!isValidGeoJsonPoint(createRestaurantDto.location)) {
          throw new BadRequestException(
            'Invalid GeoJSON location: must be { type: "Point", coordinates: [lon, lat] } within WGS84 bounds and non-[0,0]',
          );
        }
        const [lon, lat] = createRestaurantDto.location.coordinates;
        restaurantData.lat = lat;
        restaurantData.lon = lon;
        restaurantData.location = { type: 'Point', coordinates: [lon, lat] };
      }
    } else if (hasLat || hasLon) {
      const geoPoint = toGeoJsonPoint(
        createRestaurantDto.lat,
        createRestaurantDto.lon,
      );
      if (!geoPoint) {
        throw new BadRequestException(
          'Invalid restaurant coordinates: lat [-90..90] and lon [-180..180] must both be valid numbers and not [0, 0]',
        );
      }
      restaurantData.lon = geoPoint.coordinates[0];
      restaurantData.lat = geoPoint.coordinates[1];
      restaurantData.location = geoPoint;
    } else {
      delete restaurantData.lat;
      delete restaurantData.lon;
      restaurantData.location = null;
    }

    const created = new this.restaurantModel(restaurantData);
    return created.save();
  }

  async findNearby(
    lat: number,
    lon: number,
    radiusKm: number = 5,
    limit: number = 20,
    tags?: string,
    search?: string,
  ) {
    const searchCenter = parseValidCoordinatePair(lat, lon);
    if (!searchCenter) {
      throw new BadRequestException(
        'Valid non-zero latitude and longitude are required for nearby search',
      );
    }

    const radiusMeters = Math.max(1, Number(radiusKm) || 5) * 1000;
    const matchStage: any = {
      ...publicVisibilityFilter(),
      'location.type': 'Point',
      'location.coordinates.0': { $type: 'number', $gte: -180, $lte: 180 },
      'location.coordinates.1': { $type: 'number', $gte: -90, $lte: 90 },
      'location.coordinates': { $ne: [0, 0] },
    };

    if (tags && tags !== 'all' && tags !== 'Tất cả') {
      const tagList = tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (tagList.length > 0) {
        matchStage.tags = { $regex: new RegExp(tagList.join('|'), 'i') };
      }
    }

    if (search && search.trim()) {
      matchStage.$or = [
        { tenQuan: { $regex: search.trim(), $options: 'i' } },
        { diaChi: { $regex: search.trim(), $options: 'i' } },
        { tags: { $regex: search.trim(), $options: 'i' } },
      ];
    }

    try {
      const pipeline: any[] = [
        {
          $geoNear: {
            near: {
              type: 'Point',
              coordinates: [searchCenter.lon, searchCenter.lat],
            },
            distanceField: 'distanceMeters',
            maxDistance: radiusMeters,
            spherical: true,
            query: matchStage,
          },
        },
        { $limit: Math.min(100, Math.max(1, Number(limit) || 20)) },
      ];

      const results = await this.restaurantModel.aggregate(pipeline).exec();
      return results.map((item) => {
        const dto = this.mapRestaurantToDTO(item);
        dto.distance = Number(((item.distanceMeters || 0) / 1000).toFixed(2));
        return dto;
      });
    } catch (error: any) {
      this.logger.warn(
        `Fallback từ $geoNear sang Haversine query: ${error.message}`,
      );
      const candidates = await this.restaurantModel
        .find(matchStage)
        .limit(100)
        .lean()
        .exec();
      const withDist = candidates
        .map((item: any) => {
          const point = extractValidGeoPoint(item);
          if (!point) return null;
          const dist = this.getDistanceFromLatLonInKm(
            searchCenter.lat,
            searchCenter.lon,
            point.lat,
            point.lon,
          );
          if (dist > radiusKm) return null;
          const dto = this.mapRestaurantToDTO(item);
          dto.distance = Number(dist.toFixed(2));
          return dto;
        })
        .filter((item: any): item is any => item !== null);

      withDist.sort((a: any, b: any) => a.distance - b.distance);
      return withDist.slice(0, Number(limit) || 20);
    }
  }

  // [MỚI] HÀM XỬ LÝ SEARCH ẢNH
  async searchByImage(file: Express.Multer.File) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Vui lòng tải lên một ảnh món ăn');
    }
    if (!isAllowedFoodImageMime(file.mimetype)) {
      throw new BadRequestException(
        'Định dạng ảnh không được hỗ trợ (chỉ nhận JPEG, PNG, WEBP)',
      );
    }

    let aiData: AiPredictFoodResponse;
    try {
      const formData = new FormData();
      formData.append('file', Buffer.from(file.buffer), {
        filename: file.originalname || 'upload.jpg',
        contentType: file.mimetype,
      });

      const aiResponse = await firstValueFrom(
        this.httpService.post<AiPredictFoodResponse | null>(
          `${this.aiBaseUrl}/predict-food`,
          formData,
          {
            headers: {
              ...formData.getHeaders(),
              'X-Internal-AI-Key': this.internalAiKey,
            },
            timeout: AI_TIMEOUT_MS.predictFood,
            maxBodyLength: MAX_FOOD_IMAGE_BYTES * 2,
          },
        ),
      );
      aiData = aiResponse.data ?? {};
    } catch (error: unknown) {
      this.logger.error(`AI predict-food thất bại: ${describeAiError(error)}`);
      throw toAiClientException(error, {
        invalidInput: 'Ảnh không hợp lệ hoặc không đọc được',
        unavailable: 'Dịch vụ nhận diện món ăn tạm thời không khả dụng',
      });
    }

    const foodName =
      typeof aiData.food_name === 'string' && aiData.food_name.trim() !== ''
        ? aiData.food_name
        : undefined;
    const confidence =
      typeof aiData.confidence === 'number' ? aiData.confidence : null;

    if (!foodName) {
      return {
        data: [],
        total: 0,
        detectedFood: null,
        confidence,
        isConfident: false,
        message:
          typeof aiData.message === 'string' && aiData.message
            ? aiData.message
            : 'Không nhận diện được món ăn',
      };
    }

    const result = await this.findAll(
      1, // page
      50, // limit: Lấy 50 để lọc
      'diemTrungBinh', // sortBy
      'desc', // order
      'all', // rating
      'false', // openNow
      '',
      '', // lat, lon (Tạm để trống, có thể update nếu cần GPS)
      foodName, // search query (Tên món AI đoán)
    );

    let topRestaurants = result.data || [];
    topRestaurants.sort(
      (a: any, b: any) => (b.diemTrungBinh || 0) - (a.diemTrungBinh || 0),
    );
    topRestaurants = topRestaurants.slice(0, 5);

    const touristInfo = this.getSimilarDishesAndTouristInfo(foodName);

    return {
      data: topRestaurants,
      detectedFood: foodName,
      confidence,
      isConfident: aiData.is_confident !== false,
      nutrition: aiData.nutrition ?? null,
      englishName: touristInfo.englishName,
      similarDishes: touristInfo.similarDishes,
      touristGuide: touristInfo.touristGuide,
      total: topRestaurants.length,
    };
  }

  private getSimilarDishesAndTouristInfo(foodName: string) {
    const lower = (foodName || '').toLowerCase();

    if (lower.includes('phở') || lower.includes('pho')) {
      return {
        englishName: 'Vietnamese Beef Noodle Soup (Pho)',
        similarDishes: ['Bún Bò Huế', 'Phở Gà', 'Hủ Tiếu Nam Vang', 'Mì Quảng'],
        touristGuide:
          'A world-famous Vietnamese staple featuring aromatic bone broth, flat rice noodles, fresh herbs, and tender beef slices.',
      };
    } else if (lower.includes('cơm') || lower.includes('com')) {
      return {
        englishName: 'Vietnamese Broken Rice (Com Tam)',
        similarDishes: [
          'Cơm Gà Xối Mỡ',
          'Cơm Niêu',
          'Cơm Sườn nướng',
          'Cơm Tấm Chả Trứng',
        ],
        touristGuide:
          'Iconic Saigon street food consisting of fragrant broken rice served with marinated grilled pork chop, steamed egg loaf, and sweet fish sauce.',
      };
    } else if (lower.includes('bánh mì') || lower.includes('banh mi')) {
      return {
        englishName: 'Vietnamese Baguette Sandwich (Banh Mi)',
        similarDishes: ['Bánh Mì Chảo', 'Bánh Xèo', 'Gỏi Cuốn', 'Bánh Cuốn'],
        touristGuide:
          'Crispy crusty baguette stuffed with savory pate, grilled meats, pickled daikon & carrots, fresh cilantro, and chili.',
      };
    } else if (lower.includes('bún') || lower.includes('bun')) {
      return {
        englishName: 'Vietnamese Rice Noodle Bowl (Bun)',
        similarDishes: [
          'Phở Bò',
          'Bún Bò Huế',
          'Bún Riêu Cua',
          'Bún Chả Hà Nội',
        ],
        touristGuide:
          'Rich, flavorful Vietnamese noodle dish infused with herbs, savory broth, tender meats, and fresh greens.',
      };
    } else if (lower.includes('lẩu') || lower.includes('hotpot')) {
      return {
        englishName: 'Vietnamese Hotpot (Lau)',
        similarDishes: ['Lẩu Thái Cay', 'Lẩu Hải Sản', 'Lẩu Bò', 'Nướng BBQ'],
        touristGuide:
          'Simmering communal hotpot served with fresh seafood, sliced meats, seasonal green vegetables, and noodles.',
      };
    }

    return {
      englishName: foodName,
      similarDishes: ['Phở Bò', 'Bánh Mì', 'Cơm Tấm', 'Gỏi Cuốn', 'Bún Bò Huế'],
      touristGuide:
        'Delicious authentic Vietnamese dish served with traditional fresh ingredients and aromatic seasonings.',
    };
  }

  // [MỚI] GỢI Ý MÓN ĂN THEO THỜI TIẾT REALTIME + GPS
  private async fetchAiWeather(
    coords: { lat: number; lon: number } | null,
    timeout: number,
  ): Promise<AiWeatherResponse | null> {
    const payload: Record<string, unknown> = {};
    if (coords) {
      payload.user_gps = [coords.lat, coords.lon];
    }
    const aiResponse = await firstValueFrom(
      this.httpService.post<AiWeatherResponse | null>(
        `${this.aiBaseUrl}/weather-recommend`,
        payload,
        {
          headers: { 'X-Internal-AI-Key': this.internalAiKey },
          timeout,
        },
      ),
    );
    return aiResponse.data;
  }

  async getWeatherRecommendation(userLat?: string, userLon?: string) {
    const hasLat = userLat !== undefined && String(userLat).trim() !== '';
    const hasLon = userLon !== undefined && String(userLon).trim() !== '';
    let coords: { lat: number; lon: number } | null = null;
    if (hasLat || hasLon) {
      coords = parseValidCoordinatePair(userLat, userLon);
      if (!coords) {
        throw new BadRequestException(
          'Tọa độ không hợp lệ: cần cả lat (-90..90) và lon (-180..180)',
        );
      }
    }

    let aiData: AiWeatherResponse | null;
    try {
      aiData = await this.fetchAiWeather(coords, AI_TIMEOUT_MS.weather);
    } catch (error: unknown) {
      this.logger.error(
        `AI weather-recommend thất bại: ${describeAiError(error)}`,
      );
      throw toAiClientException(error, {
        invalidInput: 'Tham số gợi ý theo thời tiết không hợp lệ',
        unavailable: 'Dịch vụ gợi ý theo thời tiết tạm thời không khả dụng',
      });
    }

    if (!aiData?.weather) {
      this.logger.error('AI weather-recommend trả về thiếu trường weather');
      throw new ServiceUnavailableException(
        'Dịch vụ gợi ý theo thời tiết tạm thời không khả dụng',
      );
    }

    const scores = Array.isArray(aiData.scores) ? aiData.scores : [];
    const recommendedIds = scores
      .map((item) => (item?.id !== undefined ? String(item.id) : ''))
      .filter((id) => id !== '');

    let restaurants: any[] = [];
    if (recommendedIds.length > 0) {
      const found = await this.restaurantModel
        .find(withPublicVisibility({ _id: { $in: recommendedIds } }))
        .lean()
        .exec();

      const idMap = new Map(found.map((r: any) => [r._id.toString(), r]));
      restaurants = recommendedIds
        .map((id: string) => idMap.get(id))
        .filter(Boolean)
        .slice(0, 10)
        .map((res: any) => this.mapRestaurantToDTO(res));
    }

    return {
      weather: aiData.weather,
      data: restaurants,
      total: restaurants.length,
    };
  }

  /**
   * [TASK-P2-01 & TASK-P2-02] Gợi ý nhà hàng cá nhân hóa đa tầng (Hybrid Recommendation):
   * Kết hợp Taste DNA 6 chiều, SVD Collaborative Filtering, Ngữ cảnh thời tiết & Khoảng cách.
   */
  async getPersonalizedRecommendations(
    userId?: string,
    userLat?: string | number,
    userLon?: string | number,
    maxPrice?: number,
    limit: number = 10,
  ) {
    try {
      let tasteVector: number[] | undefined = undefined;
      let dietaryExclusions: string[] = [];

      // 1. Lấy Taste DNA vector nếu user đã đăng nhập
      if (userId && this.tasteDnaService) {
        try {
          const profile = await this.tasteDnaService.getProfile(userId);
          if (profile) {
            tasteVector = [
              profile.spicy ?? 0.5,
              profile.sweet ?? 0.5,
              profile.sour ?? 0.5,
              profile.salty ?? 0.5,
              profile.umami ?? 0.5,
              profile.bitter ?? 0.5,
            ];
            dietaryExclusions = profile.dietaryRestrictions || [];
          }
        } catch (e: any) {
          this.logger.warn(
            `Không lấy được Taste DNA cho user ${userId}: ${e.message}`,
          );
        }
      }

      // 2. Ngữ cảnh thời tiết là tín hiệu phụ: lỗi thì bỏ qua, không dùng giá trị giả định
      const weatherCoords = parseValidCoordinatePair(userLat, userLon);
      let weatherType: string | undefined;
      let temperature: number | undefined;
      try {
        const weatherData = await this.fetchAiWeather(
          weatherCoords,
          AI_TIMEOUT_MS.weatherContext,
        );
        if (typeof weatherData?.weather?.weather_type === 'string') {
          weatherType = weatherData.weather.weather_type;
        }
        if (typeof weatherData?.weather?.temperature === 'number') {
          temperature = weatherData.weather.temperature;
        }
      } catch (error: unknown) {
        this.logger.warn(
          `Bỏ qua ngữ cảnh thời tiết cho gợi ý cá nhân hóa: ${describeAiError(error)}`,
        );
      }

      // 3. Chuẩn bị payload gửi sang FastAPI Hybrid Engine
      const payload: any = {
        user_id: userId || '',
        limit: Number(limit) || 10,
        dietary_exclusions: dietaryExclusions,
      };
      if (weatherType) {
        payload.weather_type = weatherType;
      }
      if (temperature !== undefined) {
        payload.temperature = temperature;
      }

      if (userLat !== undefined && userLon !== undefined) {
        const latNum = Number(userLat);
        const lonNum = Number(userLon);
        if (!isNaN(latNum) && !isNaN(lonNum) && latNum !== 0 && lonNum !== 0) {
          payload.user_gps = [latNum, lonNum];
        }
      }

      if (tasteVector) {
        payload.taste_vector = tasteVector;
      }

      if (maxPrice && Number(maxPrice) > 0) {
        payload.max_price = Number(maxPrice);
      }

      // 4. Gọi FastAPI /recommend/hybrid
      const headers: Record<string, string> = {
        'X-Internal-AI-Key': this.internalAiKey,
      };
      const aiRes = await firstValueFrom(
        this.httpService.post(`${this.aiBaseUrl}/recommend/hybrid`, payload, {
          headers,
          timeout: 3500,
        }),
      );

      const items = aiRes.data?.items || [];
      const recommendedIds = items.map((it: any) => it.id);

      if (recommendedIds.length > 0) {
        const found = await this.restaurantModel
          .find(withPublicVisibility({ _id: { $in: recommendedIds } }))
          .lean()
          .exec();

        const docMap = new Map(found.map((r: any) => [r._id.toString(), r]));
        const itemMetaMap = new Map(items.map((it: any) => [it.id, it]));

        const hydrated = recommendedIds
          .map((id: string) => {
            const rawDoc = docMap.get(id);
            if (!rawDoc) return null;
            const dto: any = this.mapRestaurantToDTO(rawDoc);
            const meta: any = itemMetaMap.get(id) || {};
            dto.aiScore = meta.score || 0;
            dto.tasteScore = meta.taste_score || 0;
            dto.cfScore = meta.cf_score || 0;
            dto.envScore = meta.env_score || 1.0;
            dto.explanation = meta.explanation || 'Gợi ý hợp khẩu vị của bạn';
            dto.matchReasons = meta.match_reasons || [dto.explanation];
            if (meta.distance_km !== undefined) {
              dto.distance = meta.distance_km;
            }
            return dto;
          })
          .filter(Boolean);

        return {
          success: true,
          total: hydrated.length,
          isColdStart: aiRes.data?.is_cold_start ?? true,
          appliedWeights: aiRes.data?.applied_weights,
          data: hydrated,
        };
      }

      // Fallback nếu AI trả về 0 kết quả
      return this.getFallbackRecommendations(userLat, userLon, limit);
    } catch (error: any) {
      this.logger.warn(
        `AI Hybrid Recommendation lỗi, kích hoạt fallback: ${error.message}`,
      );
      return this.getFallbackRecommendations(userLat, userLon, limit);
    }
  }

  /**
   * Fallback an toàn khi AI Microservice bảo trì hoặc không có kết nối
   */
  async getFallbackRecommendations(
    userLat?: any,
    userLon?: any,
    limit: number = 10,
  ) {
    let fallbackList: any[] = [];
    let fallbackSource: 'nearby' | 'top_rated' = 'top_rated';
    if (userLat && userLon) {
      try {
        fallbackList = await this.findNearby(
          Number(userLat),
          Number(userLon),
          15,
          limit,
        );
      } catch (error: unknown) {
        const reason =
          error instanceof Error ? error.message : 'Unknown nearby error';
        this.logger.warn(
          `Fallback nearby search failed; falling back to top-rated list: ${reason}`,
        );
      }
    }

    if (!fallbackList || fallbackList.length === 0) {
      const topRated = await this.restaurantModel
        .find(publicVisibilityFilter())
        .sort({ diemTrungBinh: -1, reviewsCount: -1 })
        .limit(limit)
        .lean()
        .exec();
      fallbackList = topRated.map((r: any) => this.mapRestaurantToDTO(r));
    } else {
      fallbackSource = 'nearby';
    }

    // Không gán aiScore/tasteScore giả: danh sách này không do AI chấm điểm.
    const enriched = fallbackList.map((r: any) =>
      fallbackSource === 'nearby'
        ? {
            ...r,
            explanation: '📍 Quán gần bạn trên GastroWise',
            matchReasons: ['📍 Gần bạn'],
          }
        : {
            ...r,
            explanation: '⭐ Quán được đánh giá cao trên GastroWise',
            matchReasons: ['⭐ Đánh giá cao'],
          },
    );

    return {
      success: true,
      total: enriched.length,
      isColdStart: true,
      degraded: true,
      fallbackSource,
      data: enriched,
    };
  }

  /**
   * Đồng bộ ma trận tương tác sang AI microservice để huấn luyện lại SVD
   */
  async syncInteractionsToAi() {
    if (!this.interactionsService) {
      return { success: false, message: 'InteractionsService chưa sẵn sàng' };
    }
    try {
      const interactions = await this.interactionsService.getMatrixExport(5000);
      const headers: Record<string, string> = {
        'X-Internal-AI-Key': this.internalAiKey,
      };
      const res = await firstValueFrom(
        this.httpService.post(
          `${this.aiBaseUrl}/cf/train`,
          { interactions },
          { headers, timeout: 10000 },
        ),
      );
      return res.data;
    } catch (err: any) {
      this.logger.error(
        `Lỗi đồng bộ interaction matrix sang AI: ${err.message}`,
      );
      return { success: false, error: err.message };
    }
  }

  // --- CÁC HÀM CŨ GIỮ NGUYÊN BÊN DƯỚI ---

  private checkIsOpen(gioMoCua: string): boolean {
    if (!gioMoCua) return false;
    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const ranges = gioMoCua.split(/[|,]/).map((r) => r.trim());

    for (const range of ranges) {
      const parts = range.split('-').map((p) => p.trim());
      if (parts.length !== 2) continue;
      const [startStr, endStr] = parts;
      const toMinutes = (timeStr: string) => {
        const [h, m] = timeStr.split(':').map(Number);
        return h * 60 + m;
      };
      const start = toMinutes(startStr);
      const end = toMinutes(endStr);

      if (start <= end) {
        if (currentMinutes >= start && currentMinutes <= end) return true;
      } else {
        if (currentMinutes >= start || currentMinutes <= end) return true;
      }
    }
    return false;
  }

  private getDistanceFromLatLonInKm(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ) {
    const R = 6371;
    const dLat = this.deg2rad(lat2 - lat1);
    const dLon = this.deg2rad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.deg2rad(lat1)) *
        Math.cos(this.deg2rad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  private deg2rad(deg: number) {
    return deg * (Math.PI / 180);
  }

  private mapRestaurantToDTO(res: any) {
    const r = res.toObject ? res.toObject() : res;
    const {
      rating: normalizedRating,
      rawRating,
      ratingScale,
      isAmbiguous: isAmbiguousRating,
    } = normalizeRestaurantRating(r);
    const normalizedTags = normalizeRestaurantTags(r.tags);
    const formattedTags = formatRestaurantTagsString(r.tags);

    const reviewsCount =
      typeof r.reviewsCount === 'number' && Number.isFinite(r.reviewsCount)
        ? r.reviewsCount
        : 0;
    const inferredRatingSource: 'imported' | 'user_reviews' | 'none' =
      r.ratingSource === 'imported' ||
      r.ratingSource === 'user_reviews' ||
      r.ratingSource === 'none'
        ? r.ratingSource
        : reviewsCount > 0
          ? 'user_reviews'
          : normalizedRating > 0 && ratingScale !== 'default'
            ? 'imported'
            : 'none';

    return {
      id: r._id ? r._id.toString() : r.id,
      _id: r._id ? r._id.toString() : r.id,
      name: r.tenQuan || r.name || 'Nhà hàng GastroWise',
      tenQuan: r.tenQuan || r.name || 'Nhà hàng GastroWise',
      address: r.diaChi || r.address || 'TP. Hồ Chí Minh',
      diaChi: r.diaChi || r.address || 'TP. Hồ Chí Minh',
      coverImage: firstRealImageUrl(r.avatarUrl, r.coverImage, r.cover_image),
      avatarUrl: firstRealImageUrl(r.avatarUrl, r.coverImage, r.cover_image),
      rating: normalizedRating,
      diemTrungBinh: normalizedRating,
      rawRating,
      ratingScale,
      isAmbiguousRating,
      reviewsCount,
      ratingSource: inferredRatingSource,
      ...(typeof r.importedRating === 'number'
        ? { importedRating: r.importedRating }
        : {}),
      priceRange: r.giaCa || r.priceRange || '30.000đ - 150.000đ',
      giaCa: r.giaCa || r.priceRange || '30.000đ - 150.000đ',
      openingHours:
        r.gioMoCua || r.openingHours || r.openTime || '08:00 - 22:00',
      gioMoCua: r.gioMoCua || r.openingHours || r.openTime || '08:00 - 22:00',
      openTime: r.gioMoCua || r.openingHours || r.openTime || '08:00 - 22:00',
      cuisineTypes: normalizedTags.length > 0 ? normalizedTags : ['Nhà hàng'],
      tags: formattedTags,
      phone: r.contactPhone || r.phone || '0901 234 567',
      contactPhone: r.contactPhone || r.phone || '0901 234 567',
      description: r.description || '',
      lat: r.lat,
      lon: r.lon ?? r.lng,
      lng: r.lon ?? r.lng,
      location: r.location ?? null,
      shopeeUrl: r.urlGoc || null,
      distance: r.distance,
      status: r.status || 'open',
      isVerified: Boolean(r.isVerified),
      isFeatured: Boolean(r.isFeatured),
      // [M13.3] Review state, emitted only when set (never true in public lists).
      ...(r.requiresManualReview === true ? { requiresManualReview: true } : {}),
      ...(r.quarantineReason ? { quarantineReason: r.quarantineReason } : {}),
      ...(r.reviewStatus ? { reviewStatus: r.reviewStatus } : {}),
    };
  }

  async findAll(
    page: number = 1,
    limit: number = 32,
    sortBy: string = 'diemTrungBinh',
    order: string = 'desc',
    rating: string = 'all',
    openNow: string = 'false',
    userLat: string = '',
    userLon: string = '',
    search: string = '',
    city: string = '',
    tags: string = '',
    extraFilters: RestaurantListExtraFilters = {},
    viewer?: RestaurantActor,
  ): Promise<any> {
    const pageNum = Math.max(
      1,
      Math.min(MAX_PAGE_NUMBER, Math.floor(Number(page) || 1)),
    );
    const limitNum = Math.max(
      1,
      Math.min(MAX_PAGE_LIMIT, Math.floor(Number(limit) || 32)),
    );
    const skip = (pageNum - 1) * limitNum;

    if (
      extraFilters.minPrice !== undefined &&
      extraFilters.maxPrice !== undefined &&
      Number(extraFilters.minPrice) > Number(extraFilters.maxPrice)
    ) {
      throw new BadRequestException(
        'minPrice cannot be greater than maxPrice.',
      );
    }

    // 1. Setup Sort
    const sortOptions: any = {};
    const effectiveSortBy = sortBy === 'rating' ? 'diemTrungBinh' : sortBy;
    const allowedSortFields = [
      'diemTrungBinh',
      'diemKhongGian',
      'diemViTri',
      'diemChatLuong',
      'diemPhucVu',
      'diemGiaCa',
    ];
    const sortField =
      allowedSortFields.includes(effectiveSortBy) &&
      effectiveSortBy !== 'default'
        ? effectiveSortBy
        : 'diemTrungBinh';
    const sortDirection = order === 'asc' ? 1 : -1;
    sortOptions[sortField] = sortDirection;

    // 2. Setup Filter
    // [M13.3][RBAC] Only super_admin / admins holding `restaurants.read` may
    // list closed, pending or under-review restaurants.
    const andConditions: Array<Record<string, unknown>> = [];
    if (hasPermission(viewer, 'restaurants.read') && extraFilters.status) {
      if (extraFilters.status !== 'all') {
        andConditions.push({ status: extraFilters.status });
      }
    } else {
      andConditions.push(publicVisibilityFilter());
    }

    if (city) {
      if (city === 'hanoi') {
        andConditions.push({
          diaChi: {
            $regex:
              /Hà Nội|Ha Noi|HN|Hanoi|Ba Đình|Ba Dinh|Hoàn Kiếm|Hoan Kiem|Tây Hồ|Tay Ho|Long Biên|Long Bien|Cầu Giấy|Cau Giay|Đống Đa|Dong Da|Hai Bà Trưng|Hai Ba Trung|Hoàng Mai|Hoang Mai|Thanh Xuân|Thanh Xuan|Sóc Sơn|Soc Son|Đông Anh|Dong Anh|Gia Lâm|Gia Lam|Nam Từ Liêm|Nam Tu Liem|Bắc Từ Liêm|Bac Tu Liem|Thanh Trì|Thanh Tri|Hà Đông|Ha Dong|Sơn Tây|Son Tay/i,
          },
        });
      } else if (city === 'hcmc') {
        andConditions.push({
          diaChi: {
            $regex:
              /Hồ Chí Minh|Ho Chi Minh|TP\.?\s?HCM|TPHCM|Sài Gòn|Sai Gon|HCM|Thủ Đức|Thu Duc|Gò Vấp|Go Vap|Bình Thạnh|Binh Thanh|Tân Bình|Tan Binh|Tân Phú|Tan Phu|Phú Nhuận|Phu Nhuan|Bình Tân|Binh Tan|Củ Chi|Cu Chi|Hóc Môn|Hoc Mon|Bình Chánh|Binh Chanh|Nhà Bè|Nha Be|Cần Giờ|Can Gio|Quận\s?1|District\s?1|Q\.?1|Quận\s?3|District\s?3|Q\.?3|Quận\s?4|District\s?4|Q\.?4|Quận\s?5|District\s?5|Q\.?5|Quận\s?6|District\s?6|Q\.?6|Quận\s?7|District\s?7|Q\.?7|Quận\s?8|District\s?8|Q\.?8|Quận\s?10|District\s?10|Q\.?10|Quận\s?11|District\s?11|Q\.?11|Quận\s?12|District\s?12|Q\.?12/i,
          },
        });
      } else {
        const safeCity = escapeRegex(city.trim());
        andConditions.push({
          $or: [
            { cityId: { $regex: new RegExp(`^${safeCity}$`, 'i') } },
            { diaChi: { $regex: safeCity, $options: 'i' } },
          ],
        });
      }
    }

    const districtOrArea = (
      extraFilters.district ||
      extraFilters.area ||
      ''
    ).trim();
    if (districtOrArea) {
      andConditions.push({
        diaChi: { $regex: escapeRegex(districtOrArea), $options: 'i' },
      });
    }

    const scoreFieldToCheck = sortField;
    if (extraFilters.minRating !== undefined) {
      const minR = Number(extraFilters.minRating);
      andConditions.push({
        $or: [
          { [scoreFieldToCheck]: { $gte: minR * 2 } },
          { [scoreFieldToCheck]: { $gte: minR, $lte: 5.0 } },
        ],
      });
    } else if (rating && rating !== 'all') {
      switch (rating) {
        case 'gte4_5':
        case 'gte9':
          andConditions.push({
            $or: [
              { [scoreFieldToCheck]: { $gte: 9.0 } },
              { [scoreFieldToCheck]: { $gte: 4.5, $lte: 5.0 } },
            ],
          });
          break;
        case 'gte4':
        case '8to9':
          andConditions.push({
            $or: [
              { [scoreFieldToCheck]: { $gte: 8.0 } },
              { [scoreFieldToCheck]: { $gte: 4.0, $lte: 5.0 } },
            ],
          });
          break;
        case 'gte3_5':
        case '7to8':
          andConditions.push({
            $or: [
              { [scoreFieldToCheck]: { $gte: 7.0 } },
              { [scoreFieldToCheck]: { $gte: 3.5, $lte: 5.0 } },
            ],
          });
          break;
        case 'gte3':
        case '6to7':
          andConditions.push({
            $or: [
              { [scoreFieldToCheck]: { $gte: 6.0 } },
              { [scoreFieldToCheck]: { $gte: 3.0, $lte: 5.0 } },
            ],
          });
          break;
        case 'lt6':
          andConditions.push({ [scoreFieldToCheck]: { $lt: 6.0 } });
          break;
      }
    }

    const combinedTags = [tags, extraFilters.cuisine, extraFilters.category]
      .filter((t) => typeof t === 'string' && t.trim() && t.trim() !== 'Tất cả')
      .join(',');
    if (combinedTags) {
      const tagList = combinedTags
        .split(',')
        .map((t) => escapeRegex(t.trim()))
        .filter(Boolean);
      if (tagList.length > 0) {
        andConditions.push({
          tags: { $regex: new RegExp(tagList.join('|'), 'i') },
        });
      }
    }

    // Logic gọi AI (Text Search)
    const aiIndexMap: Record<string, number> = {};
    let isAiSearch = false;
    if (search && search.trim() !== '') {
      const safeSearch = escapeRegex(search.trim());
      isAiSearch = true;
      try {
        const payload = {
          query: search,
          user_gps:
            userLat && userLon
              ? [parseFloat(userLat), parseFloat(userLon)]
              : null,
        };
        const aiUrl = process.env.AI_SERVICE_URL || 'http://127.0.0.1:5000';
        const headers: Record<string, string> = {
          'X-Internal-AI-Key': this.internalAiKey,
        };
        const aiResponse = await firstValueFrom(
          this.httpService.post(`${aiUrl}/recommend`, payload, {
            headers,
            timeout: 2500,
          }),
        );

        const recommendedItems = aiResponse.data.scores || [];
        const recommendedIds = recommendedItems.map((item: any) => item.id);

        const keywordOrClauses = [
          { tenQuan: { $regex: safeSearch, $options: 'i' } },
          { name: { $regex: safeSearch, $options: 'i' } },
          { tags: { $regex: safeSearch, $options: 'i' } },
          { cuisines: { $regex: safeSearch, $options: 'i' } },
          { diaChi: { $regex: safeSearch, $options: 'i' } },
          { address: { $regex: safeSearch, $options: 'i' } },
        ];

        if (recommendedIds.length > 0) {
          andConditions.push({
            $or: [{ _id: { $in: recommendedIds } }, ...keywordOrClauses],
          });
          recommendedItems.forEach((item: any, index: number) => {
            aiIndexMap[item.id] = index;
          });
        } else {
          andConditions.push({ $or: keywordOrClauses });
          isAiSearch = false;
        }
      } catch (error: any) {
        console.error('Lỗi kết nối AI:', error.message);
        andConditions.push({
          $or: [
            { tenQuan: { $regex: safeSearch, $options: 'i' } },
            { name: { $regex: safeSearch, $options: 'i' } },
            { tags: { $regex: safeSearch, $options: 'i' } },
            { cuisines: { $regex: safeSearch, $options: 'i' } },
            { diaChi: { $regex: safeSearch, $options: 'i' } },
            { address: { $regex: safeSearch, $options: 'i' } },
          ],
        });
        isAiSearch = false;
      }
    }

    const filterQuery: Record<string, unknown> =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
          ? andConditions[0]
          : { $and: andConditions };

    // 3. Xác định chế độ xử lý
    const isOpenNowBool = openNow === 'true';
    const isSortDistance = sortBy === 'distance' && userLat && userLon;
    const isPriceFilterOrSort =
      extraFilters.minPrice !== undefined ||
      extraFilters.maxPrice !== undefined ||
      sortBy === 'price';
    const isManualProcessing =
      isOpenNowBool || isSortDistance || isAiSearch || isPriceFilterOrSort;

    let data: any[] = [];
    let total = 0;
    let isBoundedResult = false;
    let totalMatchingBeforePostFilter: number | undefined;

    if (isManualProcessing) {
      const rawMatchingTotal = await this.restaurantModel
        .countDocuments(filterQuery)
        .exec();
      const manualCursor = this.restaurantModel.find(filterQuery);
      const projectedManualCursor =
        typeof manualCursor.select === 'function'
          ? manualCursor.select(RESTAURANT_PUBLIC_PROJECTION)
          : manualCursor;
      const sortedManualCursor =
        typeof projectedManualCursor.sort === 'function'
          ? projectedManualCursor.sort(sortOptions)
          : projectedManualCursor;
      const fetchedCandidates = await sortedManualCursor
        .limit(MAX_MANUAL_SCAN_LIMIT + 1)
        .lean()
        .exec();

      isBoundedResult =
        fetchedCandidates.length > MAX_MANUAL_SCAN_LIMIT ||
        rawMatchingTotal > MAX_MANUAL_SCAN_LIMIT;
      if (isBoundedResult) {
        totalMatchingBeforePostFilter = Math.max(
          rawMatchingTotal,
          fetchedCandidates.length,
        );
      }
      let allCandidates = fetchedCandidates.slice(0, MAX_MANUAL_SCAN_LIMIT);

      if (userLat && userLon) {
        const userPoint = parseValidCoordinatePair(userLat, userLon);
        if (userPoint) {
          allCandidates = allCandidates.map((res: any) => {
            const point = extractValidGeoPoint(res);
            const dist = point
              ? this.getDistanceFromLatLonInKm(
                  userPoint.lat,
                  userPoint.lon,
                  point.lat,
                  point.lon,
                )
              : null;
            return { ...res, distance: dist };
          });
        }
      }

      const hasInMemoryPostFilter =
        isOpenNowBool ||
        extraFilters.minPrice !== undefined ||
        extraFilters.maxPrice !== undefined;

      if (isOpenNowBool) {
        allCandidates = allCandidates.filter((res: any) =>
          this.checkIsOpen(res.openingTime || res.gioMoCua),
        );
      }

      if (
        extraFilters.minPrice !== undefined ||
        extraFilters.maxPrice !== undefined
      ) {
        allCandidates = allCandidates.filter((res: any) => {
          const parsedVnd = parseRestaurantPriceVnd(res.giaCa || res.priceRange);
          if (
            extraFilters.minPrice !== undefined &&
            parsedVnd < Number(extraFilters.minPrice)
          ) {
            return false;
          }
          if (
            extraFilters.maxPrice !== undefined &&
            parsedVnd > Number(extraFilters.maxPrice)
          ) {
            return false;
          }
          return true;
        });
      }

      if (isAiSearch && sortField === 'diemTrungBinh' && sortBy !== 'price') {
        allCandidates.sort((a: any, b: any) => {
          if (order === 'asc') {
            return (a.diemTrungBinh || 0) - (b.diemTrungBinh || 0);
          }
          const idxA = aiIndexMap[a._id.toString()] ?? 9999;
          const idxB = aiIndexMap[b._id.toString()] ?? 9999;
          return idxA - idxB;
        });
      } else if (sortBy === 'price') {
        allCandidates.sort((a: any, b: any) => {
          const pA = parseRestaurantPriceVnd(a.giaCa || a.priceRange);
          const pB = parseRestaurantPriceVnd(b.giaCa || b.priceRange);
          return sortDirection === 1 ? pA - pB : pB - pA;
        });
      } else if (isSortDistance) {
        allCandidates.sort((a: any, b: any) => {
          const dA =
            typeof a.distance === 'number'
              ? a.distance
              : Number.POSITIVE_INFINITY;
          const dB =
            typeof b.distance === 'number'
              ? b.distance
              : Number.POSITIVE_INFINITY;
          return order === 'asc' ? dA - dB : dB - dA;
        });
      } else {
        allCandidates.sort((a: any, b: any) => {
          const valA = a[sortField] || 0;
          const valB = b[sortField] || 0;
          return sortDirection === 1 ? valA - valB : valB - valA;
        });
      }

      total = hasInMemoryPostFilter
        ? allCandidates.length
        : Math.max(rawMatchingTotal, allCandidates.length);
      data = allCandidates
        .slice(skip, skip + limitNum)
        .map((res) => this.mapRestaurantToDTO(res));
    } else {
      total = await this.restaurantModel.countDocuments(filterQuery).exec();
      const dbCursor = this.restaurantModel.find(filterQuery);
      const projectedDbCursor =
        typeof dbCursor.select === 'function'
          ? dbCursor.select(RESTAURANT_PUBLIC_PROJECTION)
          : dbCursor;
      const rawData = await projectedDbCursor
        .sort(sortOptions)
        .skip(skip)
        .limit(limitNum)
        .exec();
      data = rawData.map((res) => this.mapRestaurantToDTO(res));
    }

    const totalPages = Math.ceil(total / limitNum);
    return {
      data,
      meta: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages,
      },
      total,
      page: pageNum,
      limit: limitNum,
      currentPage: pageNum,
      totalPages,
      sortBy: sortBy,
      order: order,
      isBoundedResult,
      ...(isBoundedResult
        ? {
            evaluatedWindowLimit: MAX_MANUAL_SCAN_LIMIT,
            totalMatchingBeforePostFilter,
          }
        : {}),
    };
  }

  async findOne(
    idOrSlug: string,
    viewer?: RestaurantActor,
  ): Promise<RestaurantDocument> {
    if (!idOrSlug || !/^[a-zA-Z0-9_-]{1,128}$/.test(idOrSlug)) {
      throw new BadRequestException(
        `Invalid restaurant ID or slug "${idOrSlug}".`,
      );
    }

    let restaurant: RestaurantDocument | null = null;
    if (
      Types.ObjectId.isValid(idOrSlug) &&
      /^[0-9a-fA-F]{24}$/.test(idOrSlug)
    ) {
      restaurant = await this.restaurantModel.findById(idOrSlug).exec();
    }
    if (!restaurant) {
      restaurant = await this.restaurantModel
        .findOne({ slug: idOrSlug })
        .exec();
    }
    if (!restaurant) {
      const safeSlug = escapeRegex(idOrSlug);
      restaurant = await this.restaurantModel
        .findOne({
          urlGoc: { $regex: `${safeSlug}$`, $options: 'i' },
        })
        .exec();
    }
    if (!restaurant || !this.canViewRestaurant(restaurant, viewer))
      throw new NotFoundException(
        `Restaurant with ID or slug "${idOrSlug}" not found`,
      );
    return this.mapRestaurantToDTO(restaurant) as any;
  }

  /**
   * [M13.3][RBAC] Pending, under-review and rejected restaurants are visible
   * only to super_admin / admins holding `restaurants.read` and to the
   * restaurant's own owner; everyone else gets a 404.
   */
  private canViewRestaurant(
    restaurant: unknown,
    viewer?: RestaurantActor,
  ): boolean {
    if (!isUnverifiedRestaurant(restaurant)) {
      return true;
    }
    if (hasPermission(viewer, 'restaurants.read')) {
      return true;
    }
    const ownerId = (restaurant as { ownerId?: unknown })?.ownerId;
    const viewerId =
      typeof viewer?.userId === 'string' ? viewer.userId.trim() : '';
    return Boolean(ownerId && viewerId && String(ownerId) === viewerId);
  }

  async update(
    id: string,
    updateRestaurantDto: any,
    actor?: RestaurantActor,
  ): Promise<RestaurantDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`ID nhà hàng "${id}" không hợp lệ.`);
    }

    let existingForCheck: any = null;
    if (actor) {
      existingForCheck = await this.restaurantModel.findById(id).lean();
      if (!existingForCheck) {
        throw new NotFoundException(`Không tìm thấy nhà hàng với ID "${id}"`);
      }
      this.assertRestaurantOwnership(
        existingForCheck,
        actor,
        'restaurants.update',
      );
    }

    const dto = { ...updateRestaurantDto };
    const updateActorRole = actor?.role?.trim().toLowerCase();
    if (
      actor &&
      (updateActorRole === 'admin' || updateActorRole === 'super_admin') &&
      !hasPermission(actor, 'restaurants.approve')
    ) {
      // [RBAC] Chỉ từ chối khi giá trị thực sự đổi (form sửa thường gửi lại cả object).
      const changedApprovalFields = RESTAURANT_APPROVAL_FIELDS.filter(
        (field) =>
          dto[field] !== undefined && dto[field] !== existingForCheck?.[field],
      );
      if (changedApprovalFields.length > 0) {
        throw new ForbiddenException(
          `Access Denied: Missing permission(s): [restaurants.approve] to change ${changedApprovalFields.join(', ')}`,
        );
      }
    }
    if (actor && updateActorRole !== 'admin' && updateActorRole !== 'super_admin') {
      delete dto.isVerified;
      delete dto.isFeatured;
      delete dto.ownerId;
      // [M13.3] Owners cannot publish a restaurant that awaits or failed review.
      if (
        dto.status !== undefined &&
        dto.status !== existingForCheck?.status &&
        isUnverifiedRestaurant(existingForCheck)
      ) {
        throw new ForbiddenException(
          'This restaurant is awaiting admin review; its status can only be changed by an admin.',
        );
      }
    }

    // Đồng bộ & validate GeoJSON Point location khi lat/lon hoặc location được cập nhật
    if (dto.location !== undefined) {
      if (dto.location === null) {
        dto.location = null;
        if (dto.lat === undefined) dto.lat = null;
        if (dto.lon === undefined) dto.lon = null;
      } else if (!isValidGeoJsonPoint(dto.location)) {
        throw new BadRequestException(
          'Invalid GeoJSON location: must be { type: "Point", coordinates: [lon, lat] } within WGS84 bounds and non-[0,0]',
        );
      } else {
        dto.lon = dto.location.coordinates[0];
        dto.lat = dto.location.coordinates[1];
      }
    } else if (dto.lat !== undefined || dto.lon !== undefined) {
      if (dto.lat === null && dto.lon === null) {
        dto.location = null;
      } else {
        const existing =
          existingForCheck ?? (await this.restaurantModel.findById(id).lean());
        if (!existing) {
          throw new NotFoundException(`Không tìm thấy nhà hàng với ID "${id}"`);
        }
        const mergedLat = dto.lat !== undefined ? dto.lat : existing.lat;
        const mergedLon = dto.lon !== undefined ? dto.lon : existing.lon;
        const geoPoint = toGeoJsonPoint(mergedLat, mergedLon);
        if (!geoPoint) {
          throw new BadRequestException(
            'Invalid restaurant coordinates: lat [-90..90] and lon [-180..180] must be valid numbers and not [0, 0]',
          );
        }
        dto.lon = geoPoint.coordinates[0];
        dto.lat = geoPoint.coordinates[1];
        dto.location = geoPoint;
      }
    }

    const payload = {
      ...dto,
      ...(dto.moTa && !dto.description ? { description: dto.moTa } : {}),
    };

    const updated = await this.restaurantModel
      .findByIdAndUpdate(id, payload, { new: true, runValidators: true })
      .exec();
    if (!updated) {
      throw new NotFoundException(`Không tìm thấy nhà hàng với ID "${id}"`);
    }
    return updated;
  }

  async remove(id: string): Promise<any> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`ID nhà hàng "${id}" không hợp lệ.`);
    }
    const deleted = await this.restaurantModel.findByIdAndDelete(id).exec();
    if (!deleted) {
      throw new NotFoundException(`Không tìm thấy nhà hàng với ID "${id}"`);
    }

    const restObjId = new Types.ObjectId(id);

    // Cascade delete dependent child records & pull dangling bookmark references
    await Promise.all([
      this.menuItemModel.deleteMany({ restaurantId: restObjId }),
      this.reviewModel?.deleteMany({ restaurantId: restObjId }),
      this.userModel?.updateMany(
        { savedRestaurants: restObjId },
        { $pull: { savedRestaurants: restObjId } },
      ),
      this.favoriteCollectionModel?.updateMany(
        { restaurantIds: restObjId },
        { $pull: { restaurantIds: restObjId } },
      ),
    ]);

    return deleted;
  }

  private getRandomReply(
    type: 'success' | 'notFound' | 'error',
    params?: { count?: number; keyword?: string },
  ): string {
    const { count, keyword } = params || {};

    const templates = {
      success: [
        `Tuyệt vời! Mình tìm được ${count} quán "${keyword}" được đánh giá cao nhất cho bạn đây 👇`,
        `Có ngay! Dưới đây là ${count} địa điểm bán "${keyword}" xịn xò nhất mà mình lọc được. Mời bạn thẩm! 😋`,
        `Bingo! 🎯 Tìm thấy ${count} quán "${keyword}" cực phẩm. Bạn xem thử nhé!`,
        `Dựa trên yêu cầu "${keyword}", đây là top ${count} quán "đỉnh của chóp" mình gợi ý cho bạn.`,
        `Đã tìm ra! ${count} địa điểm này chắc chắn sẽ làm bạn hài lòng với món "${keyword}".`,
        `Món "${keyword}" hả? Dễ ợt! Mình có ${count} gợi ý siêu chất lượng bên dưới này.`,
      ],
      notFound: [
        `Hic, tiếc quá! Mình lục tung dữ liệu mà không thấy quán nào bán "${keyword}". Hay bạn thử món khác xem? 🍜`,
        `Rất tiếc, hiện tại mình chưa có dữ liệu về món "${keyword}". Bạn thử tìm "Phở", "Cơm tấm" xem sao nhé!`,
        `Ca này khó! 😅 Mình không tìm thấy kết quả nào cho "${keyword}". Bạn kiểm tra lại chính tả hoặc thử từ khóa ngắn gọn hơn nhé.`,
        `Hmm... Món này nghe lạ quá, mình chưa tìm thấy quán phù hợp. Bạn thử đổi món khác nhé?`,
      ],
      error: [
        `Ouch! Hệ thống đang bị "đau bụng" chút xíu. Bạn thử lại sau nhé! 🤒`,
        `Xin lỗi, mình đang mất kết nối tạm thời. Bạn chờ chút rồi hỏi lại nha!`,
        `Máy chủ đang bận, bạn vui lòng thử lại sau vài phút nhé!`,
      ],
    };

    const list = templates[type];
    const randomIndex = Math.floor(Math.random() * list.length);
    return list[randomIndex];
  }

  /**
   * [TASK-P5-01] AI Natural Language Food Copilot Chatbot:
   * Kết nối với FastAPI NLU Service để phân tích ý định (Intent), trích xuất thực thể (Slots),
   * gắn Action Card tương tác (Lập tour, Thẻ dinh dưỡng, Tìm gần đây) và hydrate dữ liệu quán ăn.
   */
  async chatWithAI(
    message: string,
    userLat?: string,
    userLon?: string,
    userId?: string,
  ) {
    try {
      let tasteVector: number[] | undefined = undefined;
      if (userId && this.tasteDnaService) {
        try {
          const profile = await this.tasteDnaService.getProfile(userId);
          if (profile) {
            tasteVector = [
              profile.spicy ?? 0.5,
              profile.sweet ?? 0.5,
              profile.sour ?? 0.5,
              profile.salty ?? 0.5,
              profile.umami ?? 0.5,
              profile.bitter ?? 0.5,
            ];
          }
        } catch (error: unknown) {
          const reason =
            error instanceof Error ? error.message : 'Unknown TasteDNA error';
          this.logger.warn(
            `Unable to load TasteDNA profile for AI chat; continuing without taste vector: ${reason}`,
          );
        }
      }

      const payload: any = { message };
      if (userLat && userLon) {
        const lat = parseFloat(userLat);
        const lon = parseFloat(userLon);
        if (!isNaN(lat) && !isNaN(lon) && lat !== 0 && lon !== 0) {
          payload.user_gps = [lat, lon];
        }
      }
      if (tasteVector) {
        payload.taste_vector = tasteVector;
      }

      // Gọi NLU Copilot endpoint
      const headers: Record<string, string> = {
        'X-Internal-AI-Key': this.internalAiKey,
      };
      const aiResponse = await firstValueFrom(
        this.httpService.post(`${this.aiBaseUrl}/copilot/message`, payload, {
          headers,
          timeout: 5000,
        }),
      );

      const copilotData = aiResponse.data;
      let hydratedResults: any[] = [];

      if (copilotData.results && copilotData.results.length > 0) {
        const candidateIds = copilotData.results.map((r: any) => r.id);
        const docs = await this.restaurantModel
          .find(withPublicVisibility({ _id: { $in: candidateIds } }))
          .lean()
          .exec();
        const docMap = new Map(docs.map((d: any) => [d._id.toString(), d]));

        // Chỉ trả quán công khai: kết quả AI không khớp quán hiển thị được thì bỏ,
        // không trả nguyên bản ghi thô của AI (có thể là quán chờ duyệt/đã đóng).
        hydratedResults = copilotData.results
          .map((r: any) => {
            const doc: any = docMap.get(String(r.id));
            if (!doc) return null;
            const dto: any = this.mapRestaurantToDTO(doc);
            dto.explanation = r.explanation;
            dto.distance = r.distance_km;
            return dto;
          })
          .filter(Boolean);
      }

      return {
        reply: copilotData.reply,
        intent: copilotData.intent,
        entities: copilotData.entities,
        action_card: copilotData.action_card,
        data: hydratedResults,
        results: hydratedResults,
      };
    } catch (error: unknown) {
      this.logger.warn(
        `Lỗi AI Copilot NLU, chuyển sang fallback tìm theo từ khóa: ${describeAiError(error)}`,
      );
      const result = await this.findAll(
        1,
        50,
        'diemTrungBinh',
        'desc',
        'all',
        'false',
        userLat,
        userLon,
        message,
      );

      let topRestaurants = result.data || [];
      topRestaurants.sort(
        (a: any, b: any) => (b.diemTrungBinh || 0) - (a.diemTrungBinh || 0),
      );
      topRestaurants = topRestaurants.slice(0, 5);
      const count = topRestaurants.length;

      let replyText = '';
      if (count > 0) {
        replyText = this.getRandomReply('success', { count, keyword: message });
      } else {
        replyText = this.getRandomReply('notFound', { keyword: message });
      }

      return {
        reply: replyText,
        intent: 'search_food',
        entities: {},
        action_card: {
          type: 'search_results_action',
          title: `Kết quả cho: ${message}`,
          button_text: 'Xem thêm địa điểm',
          action: 'open_explore_search',
          query: message,
        },
        data: topRestaurants,
        results: topRestaurants,
        degraded: true,
      };
    }
  }

  /**
   * [M10.9] Food discovery & restaurant/dish recommendations.
   * Core Service remains authoritative for restaurant/dish records; AI Service provides optional
   * bounded ranking signals with timeout & deterministic fallback. Zero N+1 DB queries.
   */
  async getFoodRecommendations(query: QueryFoodRecommendationsDto = {}) {
    const hasLat = query.latitude !== undefined && query.latitude !== null;
    const hasLon = query.longitude !== undefined && query.longitude !== null;
    if (hasLat !== hasLon) {
      throw new BadRequestException(
        'Both latitude and longitude must be provided together.',
      );
    }

    let userPoint: { lat: number; lon: number } | null = null;
    if (hasLat && hasLon) {
      userPoint = parseValidCoordinatePair(query.latitude, query.longitude);
      if (!userPoint) {
        throw new BadRequestException(
          'Invalid coordinates: latitude [-90..90] and longitude [-180..180] must be valid numbers and not [0, 0].',
        );
      }
    }

    if (query.radiusKm !== undefined && query.radiusKm !== null) {
      const r = Number(query.radiusKm);
      if (!Number.isFinite(r) || r < 0.1 || r > 100) {
        throw new BadRequestException(
          'radiusKm must be a finite number between 0.1 and 100.',
        );
      }
    }

    if (query.limit !== undefined && query.limit !== null) {
      const l = Number(query.limit);
      if (!Number.isInteger(l) || l < 1 || l > 50) {
        throw new BadRequestException(
          'limit must be an integer between 1 and 50.',
        );
      }
    }

    if (query.minBudget !== undefined && query.minBudget !== null) {
      const minB = Number(query.minBudget);
      if (
        !Number.isFinite(minB) ||
        minB < 0 ||
        minB > MAX_RECOMMENDATION_BUDGET_VND
      ) {
        throw new BadRequestException(
          `minBudget must be a finite number between 0 and ${MAX_RECOMMENDATION_BUDGET_VND}.`,
        );
      }
    }

    if (query.maxBudget !== undefined && query.maxBudget !== null) {
      const maxB = Number(query.maxBudget);
      if (
        !Number.isFinite(maxB) ||
        maxB < 0 ||
        maxB > MAX_RECOMMENDATION_BUDGET_VND
      ) {
        throw new BadRequestException(
          `maxBudget must be a finite number between 0 and ${MAX_RECOMMENDATION_BUDGET_VND}.`,
        );
      }
    }

    if (
      query.minBudget !== undefined &&
      query.maxBudget !== undefined &&
      Number(query.minBudget) > Number(query.maxBudget)
    ) {
      throw new BadRequestException(
        'minBudget cannot be greater than maxBudget.',
      );
    }

    if (typeof query.keyword === 'string' && query.keyword.length > 128) {
      throw new BadRequestException('keyword must not exceed 128 characters.');
    }
    if (typeof query.cuisines === 'string' && query.cuisines.length > 256) {
      throw new BadRequestException('cuisines must not exceed 256 characters.');
    }
    if (typeof query.categories === 'string' && query.categories.length > 256) {
      throw new BadRequestException(
        'categories must not exceed 256 characters.',
      );
    }

    const sanitizeTextParam = (raw?: string): string =>
      typeof raw === 'string'
        ? raw
            // Strip ASCII control characters (NUL..US, DEL) before trimming
            .replace(/[\x00-\x1f\x7f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';

    const limitNum =
      query.limit !== undefined && query.limit !== null
        ? Number(query.limit)
        : 10;
    const radiusKm =
      query.radiusKm !== undefined && query.radiusKm !== null
        ? Number(query.radiusKm)
        : 10;
    const preferences = extractPreferenceTerms(
      sanitizeTextParam(query.cuisines),
      sanitizeTextParam(query.categories),
    );
    const isVegetarianOnly = query.isVegetarian === 'true';

    const keywordTrimmed = sanitizeTextParam(query.keyword);
    const hasBudgetFilter =
      query.minBudget !== undefined || query.maxBudget !== undefined;

    // 1. Optional DB-side dish seed lookup so restaurants matching via dish name/tags/vegetarian/budget
    //    are retrieved directly from MongoDB even when outside the top-200 globally rated restaurants.
    let dishSeedRestaurantIds: unknown[] = [];
    const needsDishSeed =
      Boolean(keywordTrimmed) ||
      preferences.length > 0 ||
      isVegetarianOnly ||
      hasBudgetFilter;

    if (needsDishSeed) {
      const dishSeedClauses: Array<Record<string, unknown>> = [
        { isAvailable: { $ne: false } },
      ];
      if (isVegetarianOnly) {
        dishSeedClauses.push({ isVegetarian: true });
      }
      if (hasBudgetFilter) {
        const priceRange: Record<string, number> = { $gt: 0 };
        if (query.minBudget !== undefined) {
          priceRange.$gte = Number(query.minBudget);
        }
        if (query.maxBudget !== undefined) {
          priceRange.$lte = Number(query.maxBudget);
        }
        dishSeedClauses.push({ price: priceRange });
      }
      if (keywordTrimmed) {
        const safeKw = escapeRegex(keywordTrimmed);
        dishSeedClauses.push({
          $or: [
            { name: { $regex: safeKw, $options: 'i' } },
            { description: { $regex: safeKw, $options: 'i' } },
            { tags: { $regex: safeKw, $options: 'i' } },
          ],
        });
      }
      if (preferences.length > 0) {
        const prefRegex = new RegExp(
          preferences.map((p) => escapeRegex(p)).join('|'),
          'i',
        );
        dishSeedClauses.push({
          $or: [
            { tags: { $regex: prefRegex } },
            { name: { $regex: prefRegex } },
            { description: { $regex: prefRegex } },
          ],
        });
      }

      const dishSeedFilter: Record<string, unknown> =
        dishSeedClauses.length === 1
          ? dishSeedClauses[0]
          : { $and: dishSeedClauses };

      const seedCursor = this.menuItemModel.find(dishSeedFilter);
      const projectedSeedCursor =
        typeof seedCursor.select === 'function'
          ? seedCursor.select('restaurantId')
          : seedCursor;
      const seedDocs = await projectedSeedCursor
        .sort({ isFeatured: -1, price: 1, _id: 1 })
        .limit(MAX_RECOMMENDATION_DISH_SEED_LIMIT)
        .lean()
        .exec();

      const seenSeedIds = new Set<string>();
      for (const sd of seedDocs) {
        if (sd?.restaurantId) {
          const idKey = String(sd.restaurantId);
          if (!seenSeedIds.has(idKey)) {
            seenSeedIds.add(idKey);
            dishSeedRestaurantIds.push(sd.restaurantId);
          }
        }
      }

      // Vegetarian-only requires at least one available vegetarian dish in Core MongoDB
      if (isVegetarianOnly && dishSeedRestaurantIds.length === 0) {
        return {
          data: [],
          meta: {
            total: 0,
            limit: limitNum,
            strategy: 'deterministic' as const,
            weights: DEFAULT_FOOD_RECOMMENDATION_WEIGHTS,
          },
        };
      }
    }

    // 2. Build DB-level restaurant candidate query BEFORE applying the bounded candidate limit
    const restaurantAndClauses: Array<Record<string, unknown>> = [
      { status: 'open' },
      { requiresManualReview: { $ne: true } },
      { reviewStatus: { $ne: 'rejected' } },
    ];

    if (userPoint) {
      restaurantAndClauses.push({
        location: {
          $geoWithin: {
            $centerSphere: [[userPoint.lon, userPoint.lat], radiusKm / 6378.1],
          },
        },
      });
    }

    if (isVegetarianOnly) {
      restaurantAndClauses.push({ _id: { $in: dishSeedRestaurantIds } });
    }

    if (keywordTrimmed) {
      const safeKw = escapeRegex(keywordTrimmed);
      restaurantAndClauses.push({
        $or: [
          { tenQuan: { $regex: safeKw, $options: 'i' } },
          { name: { $regex: safeKw, $options: 'i' } },
          { tags: { $regex: safeKw, $options: 'i' } },
          { diaChi: { $regex: safeKw, $options: 'i' } },
          ...(dishSeedRestaurantIds.length > 0
            ? [{ _id: { $in: dishSeedRestaurantIds } }]
            : []),
        ],
      });
    }

    if (preferences.length > 0) {
      const prefRegex = new RegExp(
        preferences.map((p) => escapeRegex(p)).join('|'),
        'i',
      );
      restaurantAndClauses.push({
        $or: [
          { tags: { $regex: prefRegex } },
          { tenQuan: { $regex: prefRegex } },
          ...(dishSeedRestaurantIds.length > 0
            ? [{ _id: { $in: dishSeedRestaurantIds } }]
            : []),
        ],
      });
    }

    const restaurantCandidateFilter: Record<string, unknown> =
      restaurantAndClauses.length === 1
        ? restaurantAndClauses[0]
        : { $and: restaurantAndClauses };

    // 3. Fetch bounded matching open candidate restaurants from Core MongoDB (with public projection)
    const restCursor = this.restaurantModel.find(restaurantCandidateFilter);
    const projectedRestCursor =
      typeof restCursor.select === 'function'
        ? restCursor.select(RESTAURANT_PUBLIC_PROJECTION)
        : restCursor;
    const rawRestaurants = await projectedRestCursor
      .sort({ isFeatured: -1, diemTrungBinh: -1, _id: 1 })
      .limit(MAX_RECOMMENDATION_CANDIDATES)
      .lean()
      .exec();

    if (rawRestaurants.length === 0) {
      return {
        data: [],
        meta: {
          total: 0,
          limit: limitNum,
          strategy: 'deterministic' as const,
          weights: DEFAULT_FOOD_RECOMMENDATION_WEIGHTS,
        },
      };
    }

    // 4. Single batched query for all available dishes belonging to candidate restaurants (zero N+1)
    const candidateObjectIds = rawRestaurants
      .map((r: any) => r._id)
      .filter((id: unknown) => Boolean(id));
    const dishFilter: Record<string, unknown> = {
      restaurantId: { $in: candidateObjectIds },
      isAvailable: { $ne: false },
    };
    if (isVegetarianOnly) {
      dishFilter.isVegetarian = true;
    }

    const dishCursor = this.menuItemModel.find(dishFilter);
    const projectedDishCursor =
      typeof dishCursor.select === 'function'
        ? dishCursor.select(DISH_PUBLIC_PROJECTION)
        : dishCursor;
    const rawDishes = await projectedDishCursor
      .sort({ isFeatured: -1, price: 1 })
      .lean()
      .exec();

    const dishesByRestaurantId = new Map<string, Array<Record<string, unknown>>>();
    for (const d of rawDishes) {
      const rId = d?.restaurantId ? String(d.restaurantId) : '';
      if (!rId) continue;
      const list = dishesByRestaurantId.get(rId) ?? [];
      list.push(this.mapDishToDTO(d));
      dishesByRestaurantId.set(rId, list);
    }

    // 3. Optional AI Service ranking signal (strict candidate ID validation, timeout, fallback)
    const candidateIdSet = new Set<string>(
      rawRestaurants.map((r: any) => String(r._id)),
    );
    let aiScores = new Map<string, number>();
    const aiQueryText =
      query.keyword?.trim() || preferences.join(' ') || 'món ngon';

    try {
      const aiPayload = {
        query: aiQueryText,
        candidate_ids: Array.from(candidateIdSet),
        user_gps: userPoint ? [userPoint.lat, userPoint.lon] : null,
        dietary_exclusions: isVegetarianOnly ? ['vegetarian'] : [],
      };
      const aiRes = await firstValueFrom(
        this.httpService.post(`${this.aiBaseUrl}/recommend`, aiPayload, {
          headers: { 'X-Internal-AI-Key': this.internalAiKey },
          timeout: 2000,
        }),
      );
      aiScores = extractValidatedAiScores(aiRes?.data, candidateIdSet);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Unknown AI error';
      this.logger.warn(
        `AI recommendation signal unavailable; falling back to deterministic ranking: ${msg}`,
      );
      aiScores = new Map<string, number>();
    }

    // 4. Rank candidates deterministically (or hybrid when AI returned >= 1 verified Core score)
    const candidates = rawRestaurants.map((rawRest: any) => {
      const dto = this.mapRestaurantToDTO(rawRest) as Record<string, unknown>;
      const restId = String(dto.id ?? rawRest._id);
      return {
        rawRestaurant: rawRest as Record<string, unknown>,
        restaurantDto: dto,
        dishDtos: dishesByRestaurantId.get(restId) ?? [],
      };
    });

    const ranked = rankFoodRecommendations(candidates, {
      keyword: query.keyword,
      userPoint,
      radiusKm,
      minBudget: query.minBudget,
      maxBudget: query.maxBudget,
      preferences,
      isVegetarianOnly,
      aiScoresByRestaurantId: aiScores.size > 0 ? aiScores : undefined,
      weights: DEFAULT_FOOD_RECOMMENDATION_WEIGHTS,
    });

    const sliced = ranked.slice(0, limitNum);
    const strategy = aiScores.size > 0 ? 'hybrid' : 'deterministic';

    return {
      data: sliced,
      meta: {
        total: ranked.length,
        limit: limitNum,
        strategy,
        weights: DEFAULT_FOOD_RECOMMENDATION_WEIGHTS,
      },
    };
  }

  /**
   * [M10.3 / M13.3] Dry-run data-quality preview. Never writes to the database.
   * M13.3 adds read-only duplicate lookups against existing restaurants and a
   * per-record decision (valid / review_required / rejected).
   */
  async validateDataQuality(dto: ValidateRestaurantDataQualityDto) {
    const hasRawContent = dto.rawContent !== undefined;
    const hasRecords = dto.records !== undefined;
    if (!hasRawContent && !hasRecords) {
      throw new BadRequestException(
        'Either rawContent or records array is required for data quality validation.',
      );
    }
    if (hasRawContent && hasRecords) {
      throw new BadRequestException(
        'Provide exactly one of rawContent or records, not both simultaneously.',
      );
    }

    try {
      const evaluated = evaluateRestaurantDataQuality({
        rawContent: dto.rawContent,
        records: dto.records,
        format: dto.format,
        source: dto.source,
        batchId: dto.batchId,
        maxRejectedSample: dto.maxRejectedSample,
      });

      const lookup = await this.loadDuplicateLookupDocs(
        evaluated.validatedCandidates,
      );
      const review = buildRecordReviewDecisions({
        evaluation: evaluated,
        existingDocs: lookup.docs,
      });
      const dataQualitySummary = buildDataQualityReport({
        totalInputRecords: evaluated.report.totalInputRecords,
        validRecords: evaluated.report.validRecords,
        rejectedRecords: evaluated.report.rejectedRecords,
        errors: evaluated.errors,
        warnings: evaluated.warnings,
        infos: evaluated.infos,
        duplicateCandidates: [
          ...evaluated.duplicateCandidates,
          ...review.duplicateEntries,
        ],
        rejectedSample: evaluated.rejectedRecords,
      });

      return {
        batchId: evaluated.batchId,
        source: evaluated.source,
        dryRun: true,
        validationStatus: dataQualitySummary.overallQualityStatus,
        validatedRestaurants: evaluated.validatedCandidates,
        rejectedRecords: evaluated.rejectedRecords,
        fieldErrors: evaluated.errors,
        warnings: evaluated.warnings,
        infos: evaluated.infos,
        dataQualitySummary,
        decisionSummary: review.summary,
        recordDecisions: review.decisions,
        duplicateLookup: {
          existingRestaurantsCompared: lookup.docs.length,
          nearbyRadiusMeters: SUSPECTED_DUPLICATE_RADIUS_METERS,
          truncated: lookup.truncated,
        },
      };
    } catch (err) {
      if (err instanceof IngestionValidationError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  /**
   * Read-only lookups for the preview: exact keys (same query the import
   * pipeline uses), restaurants within the near-duplicate radius, and
   * restaurants sharing a phone number.
   */
  private async loadDuplicateLookupDocs(
    candidates: readonly NormalizedRestaurantCandidate[],
  ): Promise<{ docs: ExistingRestaurantSnapshot[]; truncated: boolean }> {
    if (candidates.length === 0) {
      return { docs: [], truncated: false };
    }
    const collection = (this.restaurantModel as any).collection;
    const byId = new Map<string, ExistingRestaurantSnapshot>();
    const exact = await fetchTargetedMatchingRestaurants(collection, candidates);
    for (const doc of exact) {
      byId.set(String(doc._id), doc as ExistingRestaurantSnapshot);
    }

    let truncated = false;
    const radiusRadians =
      SUSPECTED_DUPLICATE_RADIUS_METERS / EARTH_RADIUS_METERS_FOR_SPHERE;
    for (let i = 0; i < candidates.length; i += DUPLICATE_LOOKUP_CHUNK_SIZE) {
      const chunk = candidates.slice(i, i + DUPLICATE_LOOKUP_CHUNK_SIZE);
      const orClauses: Array<Record<string, unknown>> = [];
      for (const cand of chunk) {
        if (cand.location) {
          orClauses.push({
            location: {
              $geoWithin: {
                $centerSphere: [cand.location.coordinates, radiusRadians],
              },
            },
          });
        }
      }
      const phones = Array.from(
        new Set(chunk.map((c) => c.contactPhone).filter(Boolean)),
      );
      if (phones.length > 0) {
        orClauses.push({ contactPhone: { $in: phones } });
      }
      if (orClauses.length === 0) {
        continue;
      }
      const cap = chunk.length * DUPLICATE_LOOKUP_DOCS_PER_CANDIDATE;
      const docs: ExistingRestaurantSnapshot[] = await collection
        .find({ $or: orClauses }, { projection: DUPLICATE_LOOKUP_PROJECTION })
        .limit(cap + 1)
        .toArray();
      if (docs.length > cap) {
        truncated = true;
      }
      for (const doc of docs.slice(0, cap)) {
        byId.set(String(doc._id), doc);
      }
    }
    return { docs: Array.from(byId.values()), truncated };
  }

  /**
   * [M13.3] Restaurants awaiting admin review: quarantined imports and owner
   * submissions. Returns stored values as-is (no display defaults).
   */
  async getReviewQueue(page: number = 1, limit: number = 20) {
    const pageNum = Math.max(
      1,
      Math.min(MAX_PAGE_NUMBER, Math.floor(Number(page) || 1)),
    );
    const limitNum = Math.max(
      1,
      Math.min(MAX_PAGE_LIMIT, Math.floor(Number(limit) || 20)),
    );
    const [total, items] = await Promise.all([
      this.restaurantModel.countDocuments(REVIEW_QUEUE_FILTER).exec(),
      this.restaurantModel
        .find(REVIEW_QUEUE_FILTER)
        .select(REVIEW_QUEUE_PROJECTION)
        .sort({ updatedAt: -1, _id: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .lean()
        .exec(),
    ]);
    return {
      data: items,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
    };
  }

  /**
   * [RBAC] IDs of restaurants owned by `actorId` (empty for an invalid id).
   */
  private async findOwnedRestaurantIds(
    actorId: string | undefined,
  ): Promise<Types.ObjectId[]> {
    const id = typeof actorId === 'string' ? actorId.trim() : '';
    if (!id || !Types.ObjectId.isValid(id)) {
      return [];
    }
    const owned = await this.restaurantModel
      .find({ ownerId: new Types.ObjectId(id) })
      .select('_id')
      .lean()
      .exec();
    return owned.map((doc: any) => doc._id as Types.ObjectId);
  }

  private isOwnerActor(actor?: RestaurantActor): boolean {
    return (
      typeof actor?.role === 'string' &&
      actor.role.trim().toLowerCase() === 'owner'
    );
  }

  /**
   * [RBAC] GET /admin/restaurants. Admin listing that does NOT go through the
   * public visibility filter:
   * - super_admin / admin with `restaurants.read`: every restaurant, optional
   *   `status` filter;
   * - owner: only restaurants it owns (any status);
   * - anyone else: refused.
   * Response shape matches the public list (`data`, `meta`, ...).
   */
  async findAdminRestaurants(
    query: QueryAdminRestaurantsDto,
    actor: RestaurantActor,
  ) {
    const andConditions: Array<Record<string, unknown>> = [];
    if (this.isOwnerActor(actor)) {
      const actorId =
        typeof actor.userId === 'string' ? actor.userId.trim() : '';
      if (!actorId || !Types.ObjectId.isValid(actorId)) {
        throw new ForbiddenException(
          'Access Denied: Valid authenticated owner identity is required.',
        );
      }
      andConditions.push({ ownerId: new Types.ObjectId(actorId) });
    } else if (!hasPermission(actor, 'restaurants.read')) {
      throw new ForbiddenException(
        'Access Denied: Missing permission(s): [restaurants.read]',
      );
    }
    if (query.status && query.status !== 'all') {
      andConditions.push({ status: query.status });
    }
    const search = typeof query.search === 'string' ? query.search.trim() : '';
    if (search) {
      const safeSearch = escapeRegex(search);
      andConditions.push({
        $or: [
          { tenQuan: { $regex: safeSearch, $options: 'i' } },
          { diaChi: { $regex: safeSearch, $options: 'i' } },
        ],
      });
    }
    const filter: Record<string, unknown> =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
          ? andConditions[0]
          : { $and: andConditions };

    const pageNum = Math.max(
      1,
      Math.min(MAX_PAGE_NUMBER, Math.floor(Number(query.page) || 1)),
    );
    const limitNum = Math.max(
      1,
      Math.min(MAX_PAGE_LIMIT, Math.floor(Number(query.limit) || 20)),
    );
    const [total, rawData] = await Promise.all([
      this.restaurantModel.countDocuments(filter).exec(),
      this.restaurantModel
        .find(filter)
        .select(RESTAURANT_PUBLIC_PROJECTION)
        .sort({ diemTrungBinh: -1, _id: 1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .exec(),
    ]);
    const totalPages = Math.ceil(total / limitNum);
    return {
      data: rawData.map((res: any) => this.mapRestaurantToDTO(res)),
      meta: { page: pageNum, limit: limitNum, total, totalPages },
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
    };
  }

  /**
   * [RBAC] GET /admin/menu-items. super_admin / admin with `menu.read`: every
   * dish; owner: only dishes of restaurants it owns (asking for another
   * restaurant's menu is refused).
   */
  async findAdminMenuItems(query: QueryDishesDto, actor: RestaurantActor) {
    if (!this.isOwnerActor(actor)) {
      if (!hasPermission(actor, 'menu.read')) {
        throw new ForbiddenException(
          'Access Denied: Missing permission(s): [menu.read]',
        );
      }
      return this.findDishes(query);
    }
    const ownedIds = await this.findOwnedRestaurantIds(actor.userId);
    if (
      query.restaurantId &&
      query.restaurantId !== 'all' &&
      !ownedIds.some((id) => String(id) === query.restaurantId)
    ) {
      throw new ForbiddenException(
        'Access Denied: You do not own this restaurant.',
      );
    }
    return this.findDishes(query, ownedIds);
  }

  /**
   * [M13.3] Approve or reject a restaurant. The audit entry is written first;
   * if it cannot be stored the decision is refused, so no review goes
   * unrecorded.
   */
  async reviewRestaurant(
    id: string,
    decision: 'approve' | 'reject',
    note: string | undefined,
    actor: RestaurantActor,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`ID nhà hàng "${id}" không hợp lệ.`);
    }
    // [RBAC] approve -> data_quality.approve, reject -> data_quality.reject.
    const requiredPermission: AdminPermission =
      decision === 'approve' ? 'data_quality.approve' : 'data_quality.reject';
    if (!hasPermission(actor, requiredPermission)) {
      throw new ForbiddenException(
        `Access Denied: Missing permission(s): [${requiredPermission}]`,
      );
    }
    const actorId = typeof actor.userId === 'string' ? actor.userId.trim() : '';
    if (!actorId || !Types.ObjectId.isValid(actorId)) {
      throw new ForbiddenException('A valid admin identity is required.');
    }
    const trimmedNote = typeof note === 'string' ? note.trim() : '';
    if (decision === 'reject' && !trimmedNote) {
      throw new BadRequestException('A note is required when rejecting.');
    }
    if (!this.auditLogModel) {
      throw new ConflictException(
        'Review history storage is unavailable; decision not applied.',
      );
    }

    const existing: any = await this.restaurantModel.findById(id).lean().exec();
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy nhà hàng với ID "${id}"`);
    }
    if (decision === 'approve' && !isUnverifiedRestaurant(existing)) {
      throw new ConflictException('This restaurant is not awaiting review.');
    }
    if (decision === 'reject' && existing.reviewStatus === 'rejected') {
      throw new ConflictException('This restaurant is already rejected.');
    }

    const now = new Date();
    const nextStatus = decision === 'approve' ? 'open' : 'closed';
    const auditEntry = await this.auditLogModel.create({
      adminId: new Types.ObjectId(actorId),
      action: RESTAURANT_REVIEW_AUDIT_ACTIONS[decision],
      targetResource: `restaurant:${id}`,
      details: {
        restaurantId: id,
        restaurantName: existing.tenQuan,
        actorRole: actor.role,
        previousStatus: existing.status ?? null,
        previousRequiresManualReview: existing.requiresManualReview === true,
        previousQuarantineReason: existing.quarantineReason ?? null,
        previousReviewStatus: existing.reviewStatus ?? null,
        newStatus: nextStatus,
        newReviewStatus: decision === 'approve' ? 'approved' : 'rejected',
        note: trimmedNote || null,
      },
      createdAt: now,
    });

    const reviewFields = {
      requiresManualReview: false,
      reviewedAt: now,
      reviewedBy: new Types.ObjectId(actorId),
      ...(trimmedNote ? { reviewNote: trimmedNote } : {}),
    };
    const update =
      decision === 'approve'
        ? {
            $set: { ...reviewFields, status: 'open', reviewStatus: 'approved' },
            $unset: { quarantineReason: '' },
          }
        : {
            $set: {
              ...reviewFields,
              status: 'closed',
              reviewStatus: 'rejected',
              quarantineReason: ADMIN_REJECTED_REASON,
            },
          };

    let updated: any;
    try {
      updated = await this.restaurantModel
        .findByIdAndUpdate(id, update, { new: true, runValidators: true })
        .lean()
        .exec();
    } catch (err) {
      await this.auditLogModel
        .deleteOne({ _id: (auditEntry as any)._id })
        .exec()
        .catch(() => undefined);
      throw err;
    }
    if (!updated) {
      await this.auditLogModel
        .deleteOne({ _id: (auditEntry as any)._id })
        .exec()
        .catch(() => undefined);
      throw new NotFoundException(`Không tìm thấy nhà hàng với ID "${id}"`);
    }
    return {
      restaurant: updated,
      auditLogId: String((auditEntry as any)._id),
    };
  }

  /** [M13.3] Review decisions recorded for one restaurant, newest first. */
  async getReviewHistory(id: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`ID nhà hàng "${id}" không hợp lệ.`);
    }
    if (!this.auditLogModel) {
      return { data: [] };
    }
    const entries = await this.auditLogModel
      .find({
        targetResource: `restaurant:${id}`,
        action: { $in: Object.values(RESTAURANT_REVIEW_AUDIT_ACTIONS) },
      })
      .sort({ createdAt: -1 })
      .limit(100)
      .populate('adminId', 'fullName username role')
      .lean()
      .exec();
    return { data: entries };
  }
}
