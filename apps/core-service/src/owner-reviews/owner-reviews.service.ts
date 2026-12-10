import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Review, ReviewDocument } from '../reviews/schemas/review.schema';
import {
  Restaurant,
  RestaurantDocument,
} from '../restaurants/schemas/restaurant.schema';
import { QueryOwnerReviewsDto } from './dto/query-owner-reviews.dto';
import { UpdateOwnerReviewDto } from './dto/update-owner-review.dto';

interface IdOnly {
  _id: Types.ObjectId;
}
interface ReviewRef extends IdOnly {
  restaurantId: Types.ObjectId;
}
interface RestaurantRef extends IdOnly {
  ownerId?: Types.ObjectId | null;
}

const NOT_OWNED_MESSAGE = 'Nhà hàng không thuộc quyền sở hữu của bạn.';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toObjectId(
  value: string | Types.ObjectId | null | undefined,
): Types.ObjectId | null {
  const raw = value == null ? '' : value.toString();
  return /^[0-9a-fA-F]{24}$/.test(raw) ? new Types.ObjectId(raw) : null;
}

/**
 * Reviews of the restaurants owned by the authenticated owner. Ownership is
 * always resolved server-side from Restaurant.ownerId === actor id; the
 * client never supplies the owner. No fallback/sample reviews are produced.
 */
@Injectable()
export class OwnerReviewsService {
  constructor(
    @InjectModel(Review.name)
    private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(Restaurant.name)
    private readonly restaurantModel: Model<RestaurantDocument>,
  ) {}

  private requireActorId(actorId: string | undefined): Types.ObjectId {
    const id = toObjectId(actorId);
    if (!id) {
      throw new ForbiddenException('Không xác định được tài khoản chủ quán.');
    }
    return id;
  }

  async findOwnedRestaurantIds(actorId: string | undefined) {
    const ownerId = this.requireActorId(actorId);
    const rows = await this.restaurantModel
      .find({ ownerId })
      .select('_id')
      .lean<IdOnly[]>()
      .exec();
    return (rows || []).map((row) => row._id);
  }

  async listReviews(actorId: string | undefined, query: QueryOwnerReviewsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const owned = await this.findOwnedRestaurantIds(actorId);

    let scope = owned;
    if (query.restaurantId) {
      const match = owned.find((id) => String(id) === query.restaurantId);
      if (!match) {
        throw new ForbiddenException(NOT_OWNED_MESSAGE);
      }
      scope = [match];
    }

    if (scope.length === 0) {
      return { data: [], total: 0, page, limit, totalPages: 0 };
    }

    const filter: Record<string, unknown> = { restaurantId: { $in: scope } };
    if (query.status && query.status !== 'all') {
      filter.status = query.status;
    }
    const search = query.search?.trim();
    if (search) {
      const pattern = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ noiDung: pattern }, { userName: pattern }];
    }

    const [data, total] = await Promise.all([
      this.reviewModel
        .find(filter)
        .populate('restaurantId', 'tenQuan diaChi')
        .sort({ isFeatured: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.reviewModel.countDocuments(filter).exec(),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async updateReview(
    actorId: string | undefined,
    reviewId: string,
    dto: UpdateOwnerReviewDto,
  ) {
    const ownerId = this.requireActorId(actorId);

    const $set: Record<string, unknown> = {};
    if (dto.isFeatured !== undefined) {
      $set.isFeatured = dto.isFeatured;
    }
    if (dto.pinnedAt !== undefined) {
      $set.pinnedAt = dto.pinnedAt === null ? null : new Date(dto.pinnedAt);
    }
    if (Object.keys($set).length === 0) {
      throw new BadRequestException(
        'Cần ít nhất một trường: isFeatured hoặc pinnedAt.',
      );
    }

    const id = toObjectId(reviewId);
    const review = id
      ? await this.reviewModel
          .findById(id)
          .select('_id restaurantId')
          .lean<ReviewRef>()
          .exec()
      : null;
    if (!review) {
      throw new NotFoundException(`Review với ID "${reviewId}" không tồn tại.`);
    }

    const restaurant = await this.restaurantModel
      .findById(review.restaurantId)
      .select('_id ownerId')
      .lean<RestaurantRef>()
      .exec();
    // String comparison also covers legacy documents storing ownerId as a string.
    if (
      !restaurant?.ownerId ||
      String(restaurant.ownerId) !== String(ownerId)
    ) {
      throw new ForbiddenException(NOT_OWNED_MESSAGE);
    }

    const updated = await this.reviewModel
      .findOneAndUpdate(
        { _id: review._id, restaurantId: review.restaurantId },
        { $set },
        { new: true, runValidators: true },
      )
      .populate('restaurantId', 'tenQuan diaChi')
      .exec();
    if (!updated) {
      throw new NotFoundException(`Review với ID "${reviewId}" không tồn tại.`);
    }
    return updated;
  }
}
