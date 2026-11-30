import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { HttpService } from '@nestjs/axios';
import {
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { of, throwError } from 'rxjs';
import { ReviewsService } from './reviews.service';
import { Review } from './schemas/review.schema';
import { Restaurant } from '../restaurants/schemas/restaurant.schema';
import { TasteDnaService } from '../taste-dna/taste-dna.service';
import { InteractionsService } from '../interactions/interactions.service';

interface StoredRestaurant {
  _id: Types.ObjectId;
  tenQuan: string;
  tags?: string;
  diemTrungBinh?: number;
  rawRating?: number;
  ratingScale?: string;
  _ratingNormalized?: boolean;
  reviewsCount: number;
  importedRating?: number;
  importedRawRating?: number | null;
  importedRatingScale?: string | null;
  ratingSource?: 'imported' | 'user_reviews' | 'none';
  externalSource?: string;
  foodyReviewsCount?: number;
}

interface StoredReview {
  _id: Types.ObjectId;
  restaurantId: Types.ObjectId;
  userId?: Types.ObjectId;
  diemReview: number;
  noiDung: string;
  status: string;
  aiSentimentLabel: string;
  aiSentimentScore: number;
  hashtags: string[];
  createdAt: Date;
}

function createInMemoryRatingHarness(initialRestaurants: StoredRestaurant[]) {
  const restaurants = new Map<string, StoredRestaurant>(
    initialRestaurants.map((r) => [r._id.toString(), { ...r }]),
  );
  const reviews: StoredReview[] = [];

  class MockReviewModel {
    private doc: StoredReview;

    constructor(data: Record<string, any>) {
      this.doc = {
        _id: new Types.ObjectId(),
        status: 'active',
        ...data,
      } as StoredReview;
    }

    async save() {
      reviews.push({ ...this.doc });
      return { ...this.doc };
    }

    static findOne(filter: Record<string, any>) {
      return {
        exec: async () => {
          const hit = reviews.find(
            (r) =>
              (!filter.userId ||
                r.userId?.toString() === filter.userId.toString()) &&
              (!filter.restaurantId ||
                r.restaurantId.toString() === filter.restaurantId.toString()),
          );
          return hit ? { ...hit } : null;
        },
      };
    }

    static findByIdAndUpdate(id: string, dto: Record<string, any>) {
      return {
        exec: async () => {
          const idx = reviews.findIndex((r) => r._id.toString() === id);
          if (idx === -1) return null;
          reviews[idx] = { ...reviews[idx], ...dto };
          return { ...reviews[idx] };
        },
      };
    }

    static findByIdAndDelete(id: string) {
      return {
        exec: async () => {
          const idx = reviews.findIndex((r) => r._id.toString() === id);
          if (idx === -1) return null;
          const [removed] = reviews.splice(idx, 1);
          return removed;
        },
      };
    }

    static async aggregate(pipeline: any[]) {
      const matchStage = pipeline.find((s) => s.$match)?.$match || {};
      const targetRestId = matchStage.restaurantId?.toString();
      const hiddenOrPending = new Set(matchStage.status?.$nin || []);
      const matching = reviews.filter(
        (r) =>
          (!targetRestId || r.restaurantId.toString() === targetRestId) &&
          !hiddenOrPending.has(r.status || 'active'),
      );
      if (matching.length === 0) return [];
      const sum = matching.reduce((acc, r) => acc + r.diemReview, 0);
      return [
        {
          _id: matchStage.restaurantId,
          avgRating: sum / matching.length,
          totalReviews: matching.length,
        },
      ];
    }
  }

  const mockRestaurantModel = {
    findById: jest.fn((id: Types.ObjectId | string) => {
      const rec = restaurants.get(id.toString()) ?? null;
      return {
        exec: jest.fn(async () => (rec ? { ...rec } : null)),
        lean: jest.fn(async () => (rec ? { ...rec } : null)),
      };
    }),
    findOne: jest.fn().mockReturnValue({
      exec: jest.fn(async () => null),
    }),
    updateOne: jest.fn(
      async (
        filter: { _id: Types.ObjectId | string },
        update: { $set: Partial<StoredRestaurant> },
      ) => {
        const key = filter._id.toString();
        const existing = restaurants.get(key);
        if (!existing) return { modifiedCount: 0 };
        restaurants.set(key, { ...existing, ...update.$set });
        return { modifiedCount: 1 };
      },
    ),
  };

  return { restaurants, reviews, MockReviewModel, mockRestaurantModel };
}

describe('ReviewsService', () => {
  let service: ReviewsService;
  let mockHttpService: { post: jest.Mock };
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env.INTERNAL_AI_KEY = 'test_reviews_internal_ai_key_32!';
    process.env.AI_SERVICE_URL = 'http://127.0.0.1:5000';
    mockHttpService = { post: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReviewsService,
        {
          provide: getModelToken(Review.name),
          useValue: {
            find: jest.fn(),
            findById: jest.fn(),
            create: jest.fn(),
          },
        },
        {
          provide: getModelToken(Restaurant.name),
          useValue: {
            findById: jest.fn(),
            findByIdAndUpdate: jest.fn(),
          },
        },
        {
          provide: HttpService,
          useValue: mockHttpService,
        },
        {
          provide: TasteDnaService,
          useValue: {
            recordReview: jest.fn(),
            applyFeedbackEma: jest.fn(),
          },
        },
        {
          provide: InteractionsService,
          useValue: {
            recordEvent: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<ReviewsService>(ReviewsService);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should fail fast in constructor if INTERNAL_AI_KEY is missing or whitespace', () => {
    delete process.env.INTERNAL_AI_KEY;
    expect(
      () =>
        new ReviewsService(
          {} as any,
          {} as any,
          mockHttpService as any,
          {} as any,
          {} as any,
        ),
    ).toThrow(/INTERNAL_AI_KEY must be set/);

    process.env.INTERNAL_AI_KEY = '   ';
    expect(
      () =>
        new ReviewsService(
          {} as any,
          {} as any,
          mockHttpService as any,
          {} as any,
          {} as any,
        ),
    ).toThrow(/INTERNAL_AI_KEY must be set/);
  });

  it('should attach X-Internal-AI-Key header on /analyze-sentiment calls when configured', async () => {
    mockHttpService.post.mockReturnValueOnce(
      of({
        data: { label: 'POSITIVE', score: 0.92, hashtags: ['#monngon'] },
      }),
    );

    const res = await service.analyzeSentiment('Phở ngon tuyệt vời');
    expect(res).toEqual({
      label: 'POSITIVE',
      score: 0.92,
      hashtags: ['#monngon'],
    });
    expect(mockHttpService.post).toHaveBeenCalledWith(
      'http://127.0.0.1:5000/analyze-sentiment',
      { review: 'Phở ngon tuyệt vời' },
      expect.objectContaining({
        headers: {
          'X-Internal-AI-Key': 'test_reviews_internal_ai_key_32!',
        },
      }),
    );
  });

  it('should throw UnauthorizedException on 401 and ForbiddenException on 403 from AI service', async () => {
    const err401: any = new Error('Unauthorized');
    err401.response = { status: 401 };
    mockHttpService.post.mockReturnValueOnce(throwError(() => err401));
    await expect(service.analyzeSentiment('ngon')).rejects.toThrow(
      UnauthorizedException,
    );

    const err403: any = new Error('Forbidden');
    err403.response = { status: 403 };
    mockHttpService.post.mockReturnValueOnce(throwError(() => err403));
    await expect(service.analyzeSentiment('ngon')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('should fall back to local rule-based sentiment when AI service is offline', async () => {
    const netErr: any = new Error('connect ECONNREFUSED 127.0.0.1:5000');
    netErr.code = 'ECONNREFUSED';
    mockHttpService.post.mockReturnValueOnce(throwError(() => netErr));

    const res = await service.analyzeSentiment('Quán rất ngon và tuyệt');
    expect(res.label).toBe('POSITIVE');
    expect(res.hashtags).toContain('#monngon');
  });

  describe('Restaurant Rating Baseline Integrity & Aggregate Recalculation', () => {
    function buildServiceWithMemoryStore(initial: StoredRestaurant[]) {
      const harness = createInMemoryRatingHarness(initial);
      const httpStub = {
        post: jest.fn(() =>
          of({
            data: { label: 'POSITIVE', score: 0.9, hashtags: ['#ngon'] },
          }),
        ),
      };
      const reviewsSvc = new ReviewsService(
        harness.MockReviewModel as any,
        harness.mockRestaurantModel as any,
        httpStub as any,
        { applyFeedbackEma: jest.fn() } as any,
        { recordEvent: jest.fn() } as any,
      );
      return { reviewsSvc, ...harness };
    }

    it('preserves imported baseline rating when 0 reviews exist and restores it after deleting the only review', async () => {
      const restId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const { reviewsSvc, restaurants } = buildServiceWithMemoryStore([
        {
          _id: restId,
          tenQuan: 'Phở Hòa Pasteur',
          tags: 'Phở Bò',
          diemTrungBinh: 4.5,
          rawRating: 9,
          ratingScale: '10_point',
          _ratingNormalized: true,
          reviewsCount: 0,
        },
      ]);

      // Baseline initially intact with 0 user reviews
      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.5,
        rawRating: 9,
        ratingScale: '10_point',
        reviewsCount: 0,
      });

      // Create 1 user review (rating = 2) -> switches ratingSource to 'user_reviews' & snapshots baseline
      const created = (await reviewsSvc.create({
        restaurantId: restId.toHexString(),
        userId: userId.toHexString(),
        diemReview: 2,
        noiDung: 'Hơi mặn hôm nay',
      })) as any;

      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 2.0,
        reviewsCount: 1,
        ratingScale: '5_point',
        ratingSource: 'user_reviews',
        importedRating: 4.5,
        importedRawRating: 9,
        importedRatingScale: '10_point',
      });

      // Delete the only review -> must restore imported 4.5 baseline (NEVER 0!)
      await reviewsSvc.deleteReview(created._id.toString());

      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.5,
        rawRating: 9,
        ratingScale: '10_point',
        reviewsCount: 0,
        ratingSource: 'imported',
        importedRating: 4.5,
      });
    });

    it('recalculates ratings accurately across multiple creates, review edits, moderation status changes, and deletions', async () => {
      const restId = new Types.ObjectId();
      const user1 = new Types.ObjectId();
      const user2 = new Types.ObjectId();
      const user3 = new Types.ObjectId();

      const { reviewsSvc, restaurants } = buildServiceWithMemoryStore([
        {
          _id: restId,
          tenQuan: 'Bánh Mì Huynh Hoa',
          tags: 'Bánh mì',
          diemTrungBinh: 4.4,
          rawRating: 8.8,
          ratingScale: '10_point',
          _ratingNormalized: true,
          reviewsCount: 0,
        },
      ]);

      const r1 = (await reviewsSvc.create({
        restaurantId: restId.toHexString(),
        userId: user1.toHexString(),
        diemReview: 5,
        noiDung: 'Tuyệt vời',
      })) as any;
      expect(restaurants.get(restId.toString())?.diemTrungBinh).toBe(5.0);
      expect(restaurants.get(restId.toString())?.reviewsCount).toBe(1);

      const r2 = (await reviewsSvc.create({
        restaurantId: restId.toHexString(),
        userId: user2.toHexString(),
        diemReview: 3,
        noiDung: 'Khá ổn',
      })) as any;
      expect(restaurants.get(restId.toString())?.diemTrungBinh).toBe(4.0);
      expect(restaurants.get(restId.toString())?.reviewsCount).toBe(2);

      const r3 = (await reviewsSvc.create({
        restaurantId: restId.toHexString(),
        userId: user3.toHexString(),
        diemReview: 1,
        noiDung: 'Chờ hơi lâu',
      })) as any;
      // (5 + 3 + 1) / 3 = 3.0
      expect(restaurants.get(restId.toString())?.diemTrungBinh).toBe(3.0);
      expect(restaurants.get(restId.toString())?.reviewsCount).toBe(3);

      // Update review 3 from 1 -> 4 => (5 + 3 + 4) / 3 = 4.0
      await reviewsSvc.updateReview(r3._id.toString(), { diemReview: 4 });
      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.0,
        reviewsCount: 3,
        ratingSource: 'user_reviews',
      });

      // Moderation: hiding r3 excludes it => (5 + 3) / 2 = 4.0, reviewsCount = 2
      await reviewsSvc.updateReview(r3._id.toString(), { status: 'hidden' });
      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.0,
        reviewsCount: 2,
      });

      // Reactivating r3 restores count = 3
      await reviewsSvc.updateReview(r3._id.toString(), { status: 'active' });
      expect(restaurants.get(restId.toString())?.reviewsCount).toBe(3);

      // Delete user 1 (5) => (3 + 4) / 2 = 3.5
      await reviewsSvc.deleteReview(r1._id.toString());
      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 3.5,
        reviewsCount: 2,
        ratingSource: 'user_reviews',
      });

      // Delete user 2 (3) => 4.0 remaining from r3
      await reviewsSvc.deleteReview(r2._id.toString());
      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.0,
        reviewsCount: 1,
        ratingSource: 'user_reviews',
      });

      // Delete final user 3 review => restores original imported baseline 4.4
      await reviewsSvc.deleteReview(r3._id.toString());
      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.4,
        rawRating: 8.8,
        ratingScale: '10_point',
        reviewsCount: 0,
        ratingSource: 'imported',
        importedRating: 4.4,
      });
    });

    it('sets unrated restaurant with no imported baseline back to 0 and ratingSource=none after deleting only review', async () => {
      const restId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const { reviewsSvc, restaurants } = buildServiceWithMemoryStore([
        {
          _id: restId,
          tenQuan: 'Quán Mới Tạo',
          reviewsCount: 0,
        },
      ]);

      const created = (await reviewsSvc.create({
        restaurantId: restId.toHexString(),
        userId: userId.toHexString(),
        diemReview: 5,
        noiDung: 'Quán mới rất ngon',
      })) as any;

      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 5.0,
        reviewsCount: 1,
        ratingSource: 'user_reviews',
        importedRating: 0,
      });

      await reviewsSvc.deleteReview(created._id.toString());

      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 0,
        reviewsCount: 0,
        ratingSource: 'none',
        importedRating: 0,
      });
    });

    it('recovers legacy 10-point Foody baseline if importedRating was not snapshotted before M12.5', async () => {
      const restId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const { reviewsSvc, reviews, restaurants } = buildServiceWithMemoryStore([
        {
          _id: restId,
          tenQuan: 'Legacy Foody Quán',
          diemTrungBinh: 2.0,
          rawRating: 9,
          ratingScale: '10_point',
          _ratingNormalized: true,
          reviewsCount: 1,
          externalSource: 'shopeefood',
        },
      ]);
      const legacyReviewId = new Types.ObjectId();
      reviews.push({
        _id: legacyReviewId,
        restaurantId: restId,
        userId,
        diemReview: 2,
        noiDung: 'Legacy review',
        status: 'active',
        aiSentimentLabel: 'NEGATIVE',
        aiSentimentScore: 0.2,
        hashtags: [],
        createdAt: new Date(),
      });

      await reviewsSvc.deleteReview(legacyReviewId.toHexString());

      expect(restaurants.get(restId.toString())).toMatchObject({
        diemTrungBinh: 4.5,
        rawRating: 9,
        ratingScale: '10_point',
        reviewsCount: 0,
        ratingSource: 'imported',
        importedRating: 4.5,
      });
    });

    it('throws NotFoundException when updating a non-existent or invalid review ID', async () => {
      const { reviewsSvc } = buildServiceWithMemoryStore([]);
      await expect(
        reviewsSvc.updateReview('invalid-id', { diemReview: 4 }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        reviewsSvc.updateReview(new Types.ObjectId().toHexString(), {
          diemReview: 4,
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
