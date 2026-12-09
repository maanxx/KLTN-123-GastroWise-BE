import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { of } from 'rxjs';
import {
  ADMIN_REJECTED_REASON,
  OWNER_SUBMISSION_REVIEW_REASON,
  RESTAURANT_REVIEW_AUDIT_ACTIONS,
  RestaurantsService,
} from './restaurants.service';
import { RestaurantsController } from './restaurants.controller';
import { ReviewRestaurantDto } from './dto/review-restaurant.dto';
import {
  isPubliclyListedRestaurant,
  isUnverifiedRestaurant,
  PUBLIC_RESTAURANT_VISIBILITY_FILTER,
} from './restaurant-visibility';
import { RolesGuard } from '../auth/roles.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';

const VISIBILITY = {
  status: { $in: ['open', null] },
  requiresManualReview: { $ne: true },
  reviewStatus: { $ne: 'rejected' },
};

function chain<T>(result: T) {
  const c: Record<string, jest.Mock> = {};
  for (const m of ['select', 'populate', 'sort', 'skip', 'limit', 'lean']) {
    c[m] = jest.fn(() => c);
  }
  c.exec = jest.fn().mockResolvedValue(result);
  // Some service paths await `.lean()` directly instead of calling `.exec()`.
  (c as any).then = (resolve: any, reject: any) =>
    Promise.resolve(result).then(resolve, reject);
  return c;
}

/** Native-driver style cursor used by the preview's read-only lookups. */
function nativeCursor(docs: unknown[]) {
  return {
    limit: jest.fn(() => ({ toArray: jest.fn().mockResolvedValue(docs) })),
  };
}

// [RBAC] An admin holding the permissions these M13.3 flows need.
const ADMIN = {
  userId: new Types.ObjectId().toHexString(),
  role: 'admin',
  permissions: [
    'restaurants.read',
    'restaurants.create',
    'restaurants.approve',
    'data_quality.preview',
    'data_quality.approve',
    'data_quality.reject',
  ],
};
const SUPER_ADMIN = {
  userId: new Types.ObjectId().toHexString(),
  role: 'super_admin',
};
const OWNER_ID = new Types.ObjectId().toHexString();
const OWNER = { userId: OWNER_ID, role: 'owner' };

describe('M13.3 admin data quality, review workflow and public visibility', () => {
  let restaurantModel: any;
  let auditLogModel: any;
  let httpService: { post: jest.Mock; get: jest.Mock };
  let service: RestaurantsService;

  const restaurantId = new Types.ObjectId().toHexString();

  beforeEach(() => {
    process.env.INTERNAL_AI_KEY = 'm13-3-test-only-internal-key';
    restaurantModel = {
      countDocuments: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(0) })),
      find: jest.fn(() => chain([])),
      findById: jest.fn(() => chain(null)),
      findOne: jest.fn(() => chain(null)),
      findByIdAndUpdate: jest.fn(() => chain(null)),
      aggregate: jest.fn(() => ({ exec: jest.fn().mockResolvedValue([]) })),
      collection: { find: jest.fn(() => nativeCursor([])) },
    };
    auditLogModel = {
      create: jest.fn(async (doc: any) => ({
        _id: new Types.ObjectId(),
        ...doc,
      })),
      deleteOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue({}) })),
      find: jest.fn(() => chain([])),
    };
    httpService = {
      post: jest.fn().mockReturnValue(of({ data: { scores: [] } })),
      get: jest.fn().mockReturnValue(of({ data: {} })),
    };
    service = new RestaurantsService(
      restaurantModel,
      { find: jest.fn(() => chain([])) } as any,
      httpService as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      auditLogModel,
    );
  });

  describe('visibility rule', () => {
    it('exposes one shared filter: open (or legacy no status), not under review, not rejected', () => {
      expect(PUBLIC_RESTAURANT_VISIBILITY_FILTER).toEqual(VISIBILITY);
      expect(isPubliclyListedRestaurant({ status: 'open' })).toBe(true);
      expect(isPubliclyListedRestaurant({})).toBe(true);
      expect(isPubliclyListedRestaurant({ status: 'closed' })).toBe(false);
      expect(isPubliclyListedRestaurant({ status: 'pending' })).toBe(false);
      expect(
        isPubliclyListedRestaurant({
          status: 'open',
          requiresManualReview: true,
        }),
      ).toBe(false);
      expect(
        isPubliclyListedRestaurant({
          status: 'open',
          reviewStatus: 'rejected',
        }),
      ).toBe(false);
      expect(isUnverifiedRestaurant({ status: 'closed' })).toBe(false);
    });
  });

  describe('public discovery never returns unverified restaurants', () => {
    const firstFindFilter = () => restaurantModel.find.mock.calls[0][0];

    it('applies the visibility rule to an anonymous list request', async () => {
      await service.findAll(1, 10);
      expect(firstFindFilter()).toEqual(VISIBILITY);
    });

    it('ignores status=all|pending|closed from anonymous or regular users', async () => {
      for (const status of ['all', 'pending', 'closed'] as const) {
        restaurantModel.find.mockClear();
        await service.findAll(
          1,
          10,
          'rating',
          'desc',
          'all',
          'false',
          '',
          '',
          '',
          '',
          '',
          { status },
          { userId: 'u1', role: 'user' },
        );
        expect(firstFindFilter()).toEqual(VISIBILITY);
      }
    });

    it('lets owners see only the public list too', async () => {
      await service.findAll(
        1,
        10,
        'rating',
        'desc',
        'all',
        'false',
        '',
        '',
        '',
        '',
        '',
        { status: 'all' },
        OWNER,
      );
      expect(firstFindFilter()).toEqual(VISIBILITY);
    });

    it('lets admins and super admins list every status when they ask for it', async () => {
      await service.findAll(
        1,
        10,
        'rating',
        'desc',
        'all',
        'false',
        '',
        '',
        '',
        '',
        '',
        { status: 'all' },
        ADMIN,
      );
      expect(firstFindFilter()).toEqual({});
      restaurantModel.find.mockClear();
      await service.findAll(
        1,
        10,
        'rating',
        'desc',
        'all',
        'false',
        '',
        '',
        '',
        '',
        '',
        { status: 'pending' },
        SUPER_ADMIN,
      );
      expect(firstFindFilter()).toEqual({ status: 'pending' });
    });

    it('keeps the default list public for admins who do not ask for a status', async () => {
      await service.findAll(
        1,
        10,
        'rating',
        'desc',
        'all',
        'false',
        '',
        '',
        '',
        '',
        '',
        {},
        ADMIN,
      );
      expect(firstFindFilter()).toEqual(VISIBILITY);
    });

    it('filters nearby search by the visibility rule', async () => {
      await service.findNearby(10.78, 106.69, 5, 10);
      const geoNear = restaurantModel.aggregate.mock.calls[0][0][0].$geoNear;
      expect(geoNear.query).toMatchObject(VISIBILITY);
    });

    it('filters the top-rated fallback list', async () => {
      await service.getFallbackRecommendations(undefined, undefined, 5);
      expect(restaurantModel.find).toHaveBeenCalledWith(VISIBILITY);
    });

    it('drops unverified restaurants returned by AI when hydrating weather recommendations', async () => {
      const aiId = new Types.ObjectId().toHexString();
      httpService.post.mockReturnValue(
        of({ data: { weather: {}, scores: [{ id: aiId, score: 0.9 }] } }),
      );
      httpService.get.mockReturnValue(
        of({ data: { weather: {}, scores: [{ id: aiId, score: 0.9 }] } }),
      );
      await service.getWeatherRecommendation('10.78', '106.69');
      const hydrationCall = restaurantModel.find.mock.calls.find(
        ([filter]: [any]) => Array.isArray(filter?.$and),
      );
      expect(hydrationCall).toBeDefined();
      expect(hydrationCall[0].$and).toEqual([
        { _id: { $in: [aiId] } },
        VISIBILITY,
      ]);
    });

    it('returns 404 for a pending or quarantined restaurant detail to anonymous users', async () => {
      for (const doc of [
        { _id: restaurantId, tenQuan: 'Chờ duyệt', status: 'pending' },
        {
          _id: restaurantId,
          tenQuan: 'Cách ly',
          status: 'closed',
          requiresManualReview: true,
        },
        {
          _id: restaurantId,
          tenQuan: 'Bị từ chối',
          status: 'closed',
          reviewStatus: 'rejected',
        },
      ]) {
        restaurantModel.findById.mockReturnValue(chain(doc));
        await expect(service.findOne(restaurantId)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        await expect(
          service.findOne(restaurantId, { userId: 'x', role: 'user' }),
        ).rejects.toBeInstanceOf(NotFoundException);
      }
    });

    it('still shows an ordinary closed restaurant detail (existing favorites keep working)', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({ _id: restaurantId, tenQuan: 'Đã đóng', status: 'closed' }),
      );
      const dto: any = await service.findOne(restaurantId);
      expect(dto.status).toBe('closed');
    });

    it('lets admins and the owning owner open a pending restaurant detail', async () => {
      const pending = {
        _id: restaurantId,
        tenQuan: 'Quán chủ mới',
        status: 'pending',
        requiresManualReview: true,
        ownerId: new Types.ObjectId(OWNER_ID),
      };
      restaurantModel.findById.mockReturnValue(chain(pending));
      await expect(service.findOne(restaurantId, ADMIN)).resolves.toMatchObject(
        {
          status: 'pending',
          requiresManualReview: true,
        },
      );
      await expect(service.findOne(restaurantId, OWNER)).resolves.toBeDefined();
      await expect(
        service.findOne(restaurantId, {
          userId: new Types.ObjectId().toHexString(),
          role: 'owner',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('passes the verified viewer from the controller only when a user is authenticated', async () => {
      const mockService = { findAll: jest.fn(), findOne: jest.fn() };
      const controller = new RestaurantsController(mockService as any);
      await controller.findAll({ status: 'all' } as any, {});
      expect(mockService.findAll.mock.calls[0][12]).toBeUndefined();
      await controller.findAll({ status: 'all' } as any, {
        user: { userId: 'a1', role: 'admin' },
      });
      expect(mockService.findAll.mock.calls[1][12]).toEqual({
        userId: 'a1',
        role: 'admin',
        permissions: [],
      });
      await controller.findOne(restaurantId, {});
      expect(mockService.findOne).toHaveBeenLastCalledWith(
        restaurantId,
        undefined,
      );
    });
  });

  describe('owner submissions are unverified until approved', () => {
    it('creates owner restaurants as pending and flagged for review', async () => {
      const saved: any[] = [];
      const ModelCtor: any = jest.fn(function (this: any, data: any) {
        Object.assign(this, data);
        this.save = jest.fn(async () => {
          saved.push(data);
          return data;
        });
      });
      const ownerService = new RestaurantsService(
        ModelCtor,
        {} as any,
        httpService as any,
      );
      await ownerService.create({ tenQuan: 'Quán mới', status: 'open' }, OWNER);
      expect(saved[0]).toMatchObject({
        status: 'pending',
        requiresManualReview: true,
        quarantineReason: OWNER_SUBMISSION_REVIEW_REASON,
      });
    });

    it('keeps admin-created restaurants as submitted', async () => {
      const saved: any[] = [];
      const ModelCtor: any = jest.fn(function (this: any, data: any) {
        this.save = jest.fn(async () => {
          saved.push(data);
          return data;
        });
      });
      const adminService = new RestaurantsService(
        ModelCtor,
        {} as any,
        httpService as any,
      );
      await adminService.create(
        { tenQuan: 'Quán admin', status: 'open' },
        ADMIN,
      );
      expect(saved[0].status).toBe('open');
      expect(saved[0].requiresManualReview).toBeUndefined();
    });

    it('forbids an owner from publishing their own pending restaurant', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({
          _id: restaurantId,
          status: 'pending',
          requiresManualReview: true,
          ownerId: new Types.ObjectId(OWNER_ID),
        }),
      );
      await expect(
        service.update(restaurantId, { status: 'open' }, OWNER),
      ).rejects.toThrow('awaiting admin review');
      expect(restaurantModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('still lets an owner edit other fields of their pending restaurant', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({
          _id: restaurantId,
          status: 'pending',
          requiresManualReview: true,
          ownerId: new Types.ObjectId(OWNER_ID),
        }),
      );
      restaurantModel.findByIdAndUpdate.mockReturnValue(
        chain({ _id: restaurantId }),
      );
      await service.update(restaurantId, { diaChi: '12 Lê Lợi' }, OWNER);
      expect(restaurantModel.findByIdAndUpdate).toHaveBeenCalled();
    });
  });

  describe('review queue, approve / reject and audit history', () => {
    const pendingDoc = {
      _id: restaurantId,
      tenQuan: 'Quán nhập từ Foody',
      status: 'closed',
      requiresManualReview: true,
      quarantineReason: 'UPSTREAM_INACTIVE_OR_UNVERIFIED_STATUS',
    };

    it('lists restaurants awaiting review with pagination and stored values only', async () => {
      restaurantModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });
      const queryChain = chain([pendingDoc]);
      restaurantModel.find.mockReturnValue(queryChain);
      const res = await service.getReviewQueue(1, 20);
      expect(restaurantModel.find).toHaveBeenCalledWith({
        $or: [{ requiresManualReview: true }, { status: 'pending' }],
      });
      expect(res).toMatchObject({
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      expect(res.data[0]).toEqual(pendingDoc);
    });

    it('approves: writes the audit entry first, then opens and un-flags the restaurant', async () => {
      restaurantModel.findById.mockReturnValue(chain(pendingDoc));
      restaurantModel.findByIdAndUpdate.mockReturnValue(
        chain({ ...pendingDoc, status: 'open', requiresManualReview: false }),
      );
      const order: string[] = [];
      auditLogModel.create.mockImplementation(async (doc: any) => {
        order.push('audit');
        return { _id: new Types.ObjectId(), ...doc };
      });
      restaurantModel.findByIdAndUpdate.mockImplementation((...args: any[]) => {
        order.push('update');
        return chain({ ...pendingDoc, status: 'open', args });
      });

      const res = await service.reviewRestaurant(
        restaurantId,
        'approve',
        'Đã xác minh',
        ADMIN,
      );

      expect(order).toEqual(['audit', 'update']);
      const audit = auditLogModel.create.mock.calls[0][0];
      expect(audit.action).toBe(RESTAURANT_REVIEW_AUDIT_ACTIONS.approve);
      expect(audit.targetResource).toBe(`restaurant:${restaurantId}`);
      expect(String(audit.adminId)).toBe(ADMIN.userId);
      expect(audit.details).toMatchObject({
        previousStatus: 'closed',
        previousRequiresManualReview: true,
        previousQuarantineReason: 'UPSTREAM_INACTIVE_OR_UNVERIFIED_STATUS',
        newStatus: 'open',
        newReviewStatus: 'approved',
        note: 'Đã xác minh',
      });
      const [, update] = restaurantModel.findByIdAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        status: 'open',
        requiresManualReview: false,
        reviewStatus: 'approved',
        reviewNote: 'Đã xác minh',
      });
      expect(update.$unset).toEqual({ quarantineReason: '' });
      expect(res.auditLogId).toBeDefined();
    });

    it('rejects: closes the restaurant, records the reason and keeps it hidden', async () => {
      restaurantModel.findById.mockReturnValue(chain(pendingDoc));
      restaurantModel.findByIdAndUpdate.mockReturnValue(
        chain({ ...pendingDoc }),
      );
      await service.reviewRestaurant(
        restaurantId,
        'reject',
        'Trùng quán đã có',
        SUPER_ADMIN,
      );
      const [, update] = restaurantModel.findByIdAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        status: 'closed',
        requiresManualReview: false,
        reviewStatus: 'rejected',
        quarantineReason: ADMIN_REJECTED_REASON,
      });
      expect(isPubliclyListedRestaurant(update.$set)).toBe(false);
      expect(isUnverifiedRestaurant(update.$set)).toBe(true);
      expect(auditLogModel.create.mock.calls[0][0].action).toBe(
        RESTAURANT_REVIEW_AUDIT_ACTIONS.reject,
      );
    });

    it('requires a note to reject', async () => {
      await expect(
        service.reviewRestaurant(restaurantId, 'reject', '   ', ADMIN),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(auditLogModel.create).not.toHaveBeenCalled();
    });

    it('refuses reviewers who are not admins, even if called directly', async () => {
      for (const actor of [OWNER, { userId: ADMIN.userId, role: 'user' }]) {
        await expect(
          service.reviewRestaurant(restaurantId, 'approve', undefined, actor),
        ).rejects.toBeInstanceOf(ForbiddenException);
      }
      expect(auditLogModel.create).not.toHaveBeenCalled();
      expect(restaurantModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('refuses to approve a restaurant that is not awaiting review', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({ _id: restaurantId, status: 'open' }),
      );
      await expect(
        service.reviewRestaurant(restaurantId, 'approve', undefined, ADMIN),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('does not change the restaurant when the audit entry cannot be written', async () => {
      restaurantModel.findById.mockReturnValue(chain(pendingDoc));
      auditLogModel.create.mockRejectedValue(new Error('audit store down'));
      await expect(
        service.reviewRestaurant(restaurantId, 'approve', undefined, ADMIN),
      ).rejects.toThrow('audit store down');
      expect(restaurantModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('removes the audit entry if the restaurant update fails', async () => {
      restaurantModel.findById.mockReturnValue(chain(pendingDoc));
      restaurantModel.findByIdAndUpdate.mockReturnValue(chain(null));
      await expect(
        service.reviewRestaurant(restaurantId, 'approve', undefined, ADMIN),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(auditLogModel.deleteOne).toHaveBeenCalled();
    });

    it('returns review history for one restaurant, newest first', async () => {
      const historyChain = chain([{ action: 'RESTAURANT_REVIEW_APPROVE' }]);
      auditLogModel.find.mockReturnValue(historyChain);
      const res = await service.getReviewHistory(restaurantId);
      expect(auditLogModel.find).toHaveBeenCalledWith({
        targetResource: `restaurant:${restaurantId}`,
        action: {
          $in: ['RESTAURANT_REVIEW_APPROVE', 'RESTAURANT_REVIEW_REJECT'],
        },
      });
      expect(historyChain.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(historyChain.populate).toHaveBeenCalledWith(
        'adminId',
        'fullName username role',
      );
      expect(res.data).toHaveLength(1);
    });

    it('validates the review DTO', async () => {
      const bad = plainToInstance(ReviewRestaurantDto, { decision: 'delete' });
      expect((await validate(bad)).length).toBeGreaterThan(0);
      const tooLong = plainToInstance(ReviewRestaurantDto, {
        decision: 'reject',
        note: 'x'.repeat(501),
      });
      expect((await validate(tooLong)).length).toBeGreaterThan(0);
      const ok = plainToInstance(ReviewRestaurantDto, { decision: 'approve' });
      expect(await validate(ok)).toEqual([]);
    });
  });

  describe('route permissions', () => {
    const guard = new RolesGuard(new Reflector());
    const contextFor = (handler: (...args: any[]) => unknown, role: string) =>
      ({
        getHandler: () => handler,
        getClass: () => RestaurantsController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as unknown as ExecutionContext;

    const adminOnlyHandlers = [
      RestaurantsController.prototype.reviewRestaurant,
      RestaurantsController.prototype.getReviewQueue,
      RestaurantsController.prototype.getReviewHistory,
      RestaurantsController.prototype.validateDataQuality,
    ];

    it.each(['user', 'owner'])(
      'denies %s on review and data-quality routes',
      (role) => {
        for (const handler of adminOnlyHandlers) {
          expect(() => guard.canActivate(contextFor(handler, role))).toThrow(
            ForbiddenException,
          );
        }
      },
    );

    it.each(['admin', 'super_admin'])(
      'allows %s on review and data-quality routes',
      (role) => {
        for (const handler of adminOnlyHandlers) {
          expect(guard.canActivate(contextFor(handler, role))).toBe(true);
        }
      },
    );

    it('optional auth never blocks a public request', async () => {
      const optional = new OptionalJwtAuthGuard();
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({ headers: {} }),
          getResponse: () => ({}),
        }),
        getHandler: () => undefined,
        getClass: () => undefined,
        getType: () => 'http',
        getArgs: () => [{ headers: {} }, {}],
      } as unknown as ExecutionContext;
      await expect(optional.canActivate(ctx)).resolves.toBe(true);
      expect(
        optional.handleRequest(new Error('expired'), { role: 'admin' }),
      ).toBeUndefined();
      expect(optional.handleRequest(null, false)).toBeUndefined();
      expect(optional.handleRequest(null, { role: 'admin' })).toEqual({
        role: 'admin',
      });
    });
  });

  describe('data-quality preview uses the real database read-only', () => {
    const recordBase = {
      Address: '260C Pasteur, Quận 3, TP. Hồ Chí Minh',
      Latitude: 10.7863,
      Longtitude: 106.6893,
      AvgRating: 8.2,
      PriceMin: 60000,
      PriceMax: 90000,
      Cuisines: [{ Name: 'Phở' }],
      IsActive: true,
    };

    it('reports exact and suspected matches from existing restaurants without writing', async () => {
      const exactDoc = {
        _id: new Types.ObjectId(),
        externalSource: 'foody_shopeefood',
        externalSourceId: '5001',
        tenQuan: 'Phở Hòa Pasteur',
        diaChi: recordBase.Address,
        status: 'open',
      };
      const nearbyDoc = {
        _id: new Types.ObjectId(),
        tenQuan: 'Bun Bo Hue O Xuan (CN Pasteur)',
        diaChi: '270 Pasteur',
        location: { type: 'Point', coordinates: [106.6895, 10.7864] },
        status: 'open',
      };
      restaurantModel.collection.find
        .mockImplementationOnce(() => nativeCursor([exactDoc])) // exact keys
        .mockImplementationOnce(() => nativeCursor([exactDoc, nearbyDoc])); // nearby + phone

      const res: any = await service.validateDataQuality({
        records: [
          {
            ...recordBase,
            RestaurantID: 5001,
            Name: 'Phở Hòa Pasteur',
            ResUrlRewrite: 'pho-hoa',
          },
          {
            ...recordBase,
            RestaurantID: 6001,
            Name: 'Bún Bò Huế O Xuân',
            ResUrlRewrite: 'bun-bo',
            Address: '268 Pasteur',
          },
          { ...recordBase, RestaurantID: 6002, Name: '' },
        ],
      });

      // Two read-only queries; the restaurant model is never written to.
      expect(restaurantModel.collection.find).toHaveBeenCalledTimes(2);
      const nearbyFilter = restaurantModel.collection.find.mock.calls[1][0];
      expect(JSON.stringify(nearbyFilter)).toContain('$centerSphere');
      expect(restaurantModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(auditLogModel.create).not.toHaveBeenCalled();

      expect(res.dryRun).toBe(true);
      expect(res.decisionSummary).toEqual({
        valid: 1,
        reviewRequired: 1,
        rejected: 1,
        exactDuplicates: 1,
        suspectedDuplicates: 1,
      });
      const [first, second, third] = res.recordDecisions;
      expect(first).toMatchObject({
        decision: 'valid',
        plannedAction: 'update',
      });
      expect(first.duplicateMatches[0]).toMatchObject({
        certainty: 'exact',
        matchedDocId: String(exactDoc._id),
      });
      expect(second.decision).toBe('review_required');
      expect(second.duplicateMatches[0]).toMatchObject({
        certainty: 'suspected',
        matchedDocId: String(nearbyDoc._id),
      });
      expect(third).toMatchObject({
        decision: 'rejected',
        reasons: ['MISSING_NAME'],
      });
      expect(res.dataQualitySummary.duplicateCandidates).toMatchObject({
        existingDbCandidateCount: 1,
        suspectedCount: 1,
      });
      expect(res.duplicateLookup).toMatchObject({
        existingRestaurantsCompared: 2,
        nearbyRadiusMeters: 150,
        truncated: false,
      });
    });

    it('skips database lookups when every record is rejected', async () => {
      const res: any = await service.validateDataQuality({
        records: [{ RestaurantID: 1, Name: '' }],
      });
      expect(restaurantModel.collection.find).not.toHaveBeenCalled();
      expect(res.decisionSummary.rejected).toBe(1);
      expect(res.validationStatus).toBe('FAILED');
    });

    it('still rejects requests with both or neither input', async () => {
      await expect(service.validateDataQuality({})).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        service.validateDataQuality({ rawContent: '[]', records: [] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
