import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ReviewsService, publicReviewFilter } from './reviews.service';
import { AdminReviewsController } from './admin-reviews.controller';
import { ReviewsController } from './reviews.controller';

/**
 * Public review reads must never expose moderation states (hidden, pending),
 * reviews of non-public restaurants, or reviews that are not in the database.
 */
const query = (result: unknown) => {
  const q: Record<string, jest.Mock> = {};
  for (const m of ['populate', 'sort', 'skip', 'limit']) {
    q[m] = jest.fn(() => q);
  }
  q.exec = jest.fn(() => Promise.resolve(result));
  return q;
};

function build(opts: {
  restaurant?: Record<string, unknown> | null;
  reviews?: unknown[];
  nonPublicRestaurantIds?: Types.ObjectId[];
}) {
  const reviewModel = {
    find: jest.fn(() => query(opts.reviews ?? [])),
    countDocuments: jest.fn(() => query((opts.reviews ?? []).length)),
  };
  const restaurantModel = {
    findById: jest.fn(() => query(opts.restaurant ?? null)),
    findOne: jest.fn(() => query(opts.restaurant ?? null)),
    distinct: jest.fn(() => query(opts.nonPublicRestaurantIds ?? [])),
  };
  process.env.INTERNAL_AI_KEY = 'test_reviews_internal_ai_key_32!';
  const service = new ReviewsService(
    reviewModel as never,
    restaurantModel as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, reviewModel, restaurantModel };
}

const openRestaurant = () => ({
  _id: new Types.ObjectId(),
  tenQuan: 'Quán thật',
  status: 'open',
});

describe('Public review visibility', () => {
  it('public filter excludes hidden and pending reviews', () => {
    expect(publicReviewFilter()).toEqual({
      status: { $nin: ['hidden', 'pending'] },
    });
    expect(publicReviewFilter()).not.toBe(publicReviewFilter());
  });

  describe('findByRestaurantId', () => {
    it('returns only public reviews of a public restaurant', async () => {
      const r = openRestaurant();
      const stored = [{ _id: new Types.ObjectId(), restaurantId: r._id }];
      const { service, reviewModel } = build({
        restaurant: r,
        reviews: stored,
      });

      await expect(service.findByRestaurantId(String(r._id))).resolves.toBe(
        stored,
      );
      expect(reviewModel.find).toHaveBeenCalledWith({
        restaurantId: r._id,
        status: { $nin: ['hidden', 'pending'] },
      });
    });

    it('returns an empty list, never fabricated reviews, when a restaurant has none', async () => {
      const r = openRestaurant();
      const { service } = build({ restaurant: r, reviews: [] });

      await expect(service.findByRestaurantId(String(r._id))).resolves.toEqual(
        [],
      );
      expect(
        (service as unknown as Record<string, unknown>).generateFallbackReviews,
      ).toBeUndefined();
    });

    it('answers 404 for an unknown restaurant id or slug', async () => {
      const { service, reviewModel } = build({ restaurant: null });

      await expect(
        service.findByRestaurantId('0123456789abcdef01234567'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.findByRestaurantId('khong-ton-tai'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(reviewModel.find).not.toHaveBeenCalled();
    });

    it('still serves reviews of a closed restaurant (its page stays viewable)', async () => {
      const r = { ...openRestaurant(), status: 'closed' };
      const { service, reviewModel } = build({ restaurant: r });
      await expect(service.findByRestaurantId(String(r._id))).resolves.toEqual(
        [],
      );
      expect(reviewModel.find).toHaveBeenCalled();
    });

    it.each([
      { status: 'pending' },
      { status: 'open', requiresManualReview: true },
      { status: 'open', reviewStatus: 'rejected' },
    ])(
      'answers 404 for a restaurant that is not public (%o)',
      async (extra) => {
        const { service, reviewModel } = build({
          restaurant: { ...openRestaurant(), ...extra },
        });

        await expect(
          service.findByRestaurantId('0123456789abcdef01234567'),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(reviewModel.find).not.toHaveBeenCalled();
      },
    );

    it('matches a slug literally (regex characters are escaped)', async () => {
      const r = openRestaurant();
      const { service, restaurantModel } = build({ restaurant: r });

      await service.findByRestaurantId('a.b*');
      expect(restaurantModel.findOne).toHaveBeenCalledWith({
        $or: [
          { slug: 'a.b*' },
          { urlGoc: { $regex: 'a\\.b\\*$', $options: 'i' } },
        ],
      });
    });
  });

  it('findByRestaurantUrl returns only public reviews', async () => {
    const { service, reviewModel } = build({});
    await service.findByRestaurantUrl('https://foody.vn/x');
    expect(reviewModel.find).toHaveBeenCalledWith({
      urlGoc: 'https://foody.vn/x',
      status: { $nin: ['hidden', 'pending'] },
    });
  });

  describe('getAllReviews', () => {
    it('public listing ignores a client status filter and hides non-public restaurants', async () => {
      const hiddenRestaurant = new Types.ObjectId();
      const { service, reviewModel, restaurantModel } = build({
        nonPublicRestaurantIds: [hiddenRestaurant],
      });

      const res = await service.getAllReviews({
        status: 'hidden',
        limit: '100000',
      });

      const filter = (reviewModel.find.mock.calls[0] as unknown[])[0];
      expect(filter).toEqual({
        status: { $nin: ['hidden', 'pending'] },
        restaurantId: { $nin: [hiddenRestaurant] },
      });
      expect(restaurantModel.distinct).toHaveBeenCalledWith('_id', {
        $or: [
          { status: 'pending' },
          { requiresManualReview: true },
          { reviewStatus: 'rejected' },
        ],
      });
      expect(res.limit).toBe(100);
    });

    it('moderator listing keeps every status and the requested filter', async () => {
      const { service, reviewModel, restaurantModel } = build({});

      const res = await service.getAllReviews(
        { status: 'hidden', limit: '200' },
        { includeNonPublic: true },
      );

      expect((reviewModel.find.mock.calls[0] as unknown[])[0]).toEqual({
        status: 'hidden',
      });
      expect(restaurantModel.distinct).not.toHaveBeenCalled();
      expect(res.limit).toBe(200);
    });
  });

  describe('controllers', () => {
    const service = {
      getAllReviews: jest.fn(() => Promise.resolve({ data: [] })),
    };

    beforeEach(() => service.getAllReviews.mockClear());

    it('/admin/reviews lists every status', async () => {
      const ctrl = new AdminReviewsController(service as never);
      await ctrl.listReviews({ status: 'hidden' });
      expect(service.getAllReviews).toHaveBeenCalledWith(
        { status: 'hidden' },
        { includeNonPublic: true },
      );
    });

    it('public /reviews/all uses the public listing', async () => {
      const ctrl = new ReviewsController(service as never);
      await ctrl.getAll({ status: 'hidden' });
      expect(service.getAllReviews).toHaveBeenCalledWith({ status: 'hidden' });
    });
  });
});
