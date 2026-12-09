/**
 * [RBAC] Service-level authorization for restaurants and menus:
 * owner isolation in the admin listings, permission-gated privileged branches
 * of the public API, restaurants.approve, and data-quality decisions.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { of } from 'rxjs';
import {
  ADMIN_UNAPPROVED_SUBMISSION_REASON,
  RestaurantsService,
} from './restaurants.service';

function chain<T>(result: T) {
  const c: Record<string, jest.Mock> = {};
  for (const m of ['select', 'populate', 'sort', 'skip', 'limit', 'lean']) {
    c[m] = jest.fn(() => c);
  }
  c.exec = jest.fn().mockResolvedValue(result);
  (c as any).then = (resolve: any, reject: any) =>
    Promise.resolve(result).then(resolve, reject);
  return c;
}

const VISIBILITY = {
  status: { $in: ['open', null] },
  requiresManualReview: { $ne: true },
  reviewStatus: { $ne: 'rejected' },
};
const id = () => new Types.ObjectId().toHexString();
const OWNER_A = { userId: id(), role: 'owner' };
const OWNER_B = { userId: id(), role: 'owner' };
const SUPER = { userId: id(), role: 'super_admin' };
const admin = (...permissions: string[]) => ({
  userId: id(),
  role: 'admin',
  permissions,
});
const USER = { userId: id(), role: 'user', permissions: ['restaurants.read'] };

describe('[RBAC] RestaurantsService authorization', () => {
  let restaurantModel: any;
  let menuItemModel: any;
  let auditLogModel: any;
  let service: RestaurantsService;

  const listPublic = (status: string, viewer: any) =>
    service.findAll(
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
      viewer,
    );
  const lastFilter = (model: any) => model.find.mock.calls.at(-1)[0];

  beforeEach(() => {
    process.env.INTERNAL_AI_KEY = 'rbac-test-only-internal-key';
    restaurantModel = {
      countDocuments: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(0) })),
      find: jest.fn(() => chain([])),
      findById: jest.fn(() => chain(null)),
      findOne: jest.fn(() => chain(null)),
      findByIdAndUpdate: jest.fn(() => chain({ _id: 'x' })),
      findByIdAndDelete: jest.fn(() => chain({ _id: 'x' })),
      aggregate: jest.fn(() => ({ exec: jest.fn().mockResolvedValue([]) })),
    };
    menuItemModel = {
      find: jest.fn(() => chain([])),
      countDocuments: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(0) })),
      findById: jest.fn(() => chain(null)),
      findByIdAndUpdate: jest.fn(() => chain({ _id: 'm' })),
      findByIdAndDelete: jest.fn(() => chain({ _id: 'm' })),
    };
    auditLogModel = {
      create: jest.fn(async (doc: any) => ({
        _id: new Types.ObjectId(),
        ...doc,
      })),
      deleteOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue({}) })),
      find: jest.fn(() => chain([])),
    };
    service = new RestaurantsService(
      restaurantModel,
      menuItemModel,
      {
        post: jest.fn().mockReturnValue(of({ data: {} })),
        get: jest.fn(),
      } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      auditLogModel,
    );
  });

  describe('GET /admin/restaurants (findAdminRestaurants)', () => {
    it('limits an owner to its own restaurants, whatever filter it sends', async () => {
      await service.findAdminRestaurants({ status: 'all' }, OWNER_A);
      expect(lastFilter(restaurantModel)).toEqual({
        ownerId: new Types.ObjectId(OWNER_A.userId),
      });
      await service.findAdminRestaurants(
        { status: 'pending', search: 'phở' },
        OWNER_A,
      );
      const filter = lastFilter(restaurantModel);
      expect(filter.$and[0]).toEqual({
        ownerId: new Types.ObjectId(OWNER_A.userId),
      });
      expect(filter.$and).toContainEqual({ status: 'pending' });
    });

    it('refuses an owner without a valid identity', async () => {
      await expect(
        service.findAdminRestaurants(
          {},
          { role: 'owner', userId: 'not-an-id' },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lists every restaurant (no public filter) for restaurants.read and super_admin', async () => {
      await service.findAdminRestaurants({}, admin('restaurants.read'));
      expect(lastFilter(restaurantModel)).toEqual({});
      await service.findAdminRestaurants({ status: 'closed' }, SUPER);
      expect(lastFilter(restaurantModel)).toEqual({ status: 'closed' });
    });

    it('refuses an admin without restaurants.read and a user', async () => {
      for (const actor of [admin(), admin('restaurants.update'), USER]) {
        await expect(service.findAdminRestaurants({}, actor)).rejects.toThrow(
          'restaurants.read',
        );
      }
      expect(restaurantModel.find).not.toHaveBeenCalled();
    });

    it('escapes the search text (no regex injection)', async () => {
      await service.findAdminRestaurants({ search: '.*(' }, SUPER);
      expect(JSON.stringify(lastFilter(restaurantModel))).toContain(
        '\\\\.\\\\*\\\\(',
      );
    });
  });

  describe('GET /admin/menu-items (findAdminMenuItems)', () => {
    const ownedIds = [new Types.ObjectId(), new Types.ObjectId()];

    it('limits an owner to dishes of its own restaurants', async () => {
      restaurantModel.find.mockReturnValueOnce(
        chain(ownedIds.map((_id) => ({ _id }))),
      );
      await service.findAdminMenuItems({}, OWNER_A);
      expect(restaurantModel.find).toHaveBeenCalledWith({
        ownerId: new Types.ObjectId(OWNER_A.userId),
      });
      expect(lastFilter(menuItemModel)).toEqual({
        restaurantId: { $in: ownedIds },
      });
    });

    it('refuses an owner asking for another restaurant menu', async () => {
      restaurantModel.find.mockReturnValueOnce(
        chain(ownedIds.map((_id) => ({ _id }))),
      );
      await expect(
        service.findAdminMenuItems({ restaurantId: id() }, OWNER_A),
      ).rejects.toThrow('You do not own this restaurant');
      expect(menuItemModel.find).not.toHaveBeenCalled();
    });

    it('returns nothing for an owner that owns no restaurant', async () => {
      restaurantModel.find.mockReturnValueOnce(chain([]));
      await service.findAdminMenuItems({}, OWNER_B);
      expect(lastFilter(menuItemModel)).toEqual({ restaurantId: { $in: [] } });
    });

    it('lists every dish for menu.read; refuses an admin without it', async () => {
      await service.findAdminMenuItems({}, admin('menu.read'));
      expect(lastFilter(menuItemModel)).toEqual({});
      await expect(
        service.findAdminMenuItems({}, admin('menu.update')),
      ).rejects.toThrow('menu.read');
      await expect(service.findAdminMenuItems({}, USER)).rejects.toThrow(
        'menu.read',
      );
    });
  });

  describe('public API: privileged branches need restaurants.read', () => {
    it('keeps the public filter for an admin without restaurants.read and for any user', async () => {
      for (const viewer of [
        admin(),
        admin('restaurants.update'),
        USER,
        undefined,
      ]) {
        restaurantModel.find.mockClear();
        await listPublic('all', viewer);
        expect(JSON.stringify(lastFilter(restaurantModel))).toContain(
          JSON.stringify(VISIBILITY),
        );
      }
    });

    it('lifts the public filter only for restaurants.read / super_admin', async () => {
      await listPublic('all', admin('restaurants.read'));
      expect(lastFilter(restaurantModel)).toEqual({});
      await listPublic('pending', SUPER);
      expect(lastFilter(restaurantModel)).toEqual({ status: 'pending' });
    });

    it('opens a pending restaurant detail only for restaurants.read, super_admin and its owner', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({
          _id: id(),
          status: 'pending',
          requiresManualReview: true,
          ownerId: new Types.ObjectId(OWNER_A.userId),
        }),
      );
      await expect(
        service.findOne(id(), admin('restaurants.read')),
      ).resolves.toBeDefined();
      await expect(service.findOne(id(), SUPER)).resolves.toBeDefined();
      await expect(service.findOne(id(), OWNER_A)).resolves.toBeDefined();
      for (const viewer of [admin(), OWNER_B, USER, undefined]) {
        await expect(service.findOne(id(), viewer)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      }
    });

    it('does not scope the public GET /dishes', async () => {
      await service.findDishes({});
      expect(lastFilter(menuItemModel)).toEqual({});
    });
  });

  describe('restaurants.approve', () => {
    const captureCreate = () => {
      const saved: any[] = [];
      const ModelCtor: any = jest.fn(function (this: any, data: any) {
        this.save = jest.fn(async () => {
          saved.push(data);
          return data;
        });
      });
      const svc = new RestaurantsService(ModelCtor, menuItemModel, {
        post: jest.fn(),
      } as any);
      return { svc, saved };
    };

    it('an admin without restaurants.approve creates a restaurant that awaits approval', async () => {
      const { svc, saved } = captureCreate();
      await svc.create(
        {
          tenQuan: 'Quán mới',
          status: 'open',
          isVerified: true,
          isFeatured: true,
        },
        admin('restaurants.create'),
      );
      expect(saved[0]).toMatchObject({
        status: 'pending',
        requiresManualReview: true,
        quarantineReason: ADMIN_UNAPPROVED_SUBMISSION_REASON,
      });
      expect(saved[0].isVerified).toBeUndefined();
      expect(saved[0].isFeatured).toBeUndefined();
      expect(saved[0].ownerId).toBeUndefined();
    });

    it('an admin with restaurants.approve (and super_admin) publishes as submitted', async () => {
      for (const actor of [
        admin('restaurants.create', 'restaurants.approve'),
        SUPER,
      ]) {
        const { svc, saved } = captureCreate();
        await svc.create(
          { tenQuan: 'Quán', status: 'open', isVerified: true },
          actor,
        );
        expect(saved[0]).toMatchObject({ status: 'open', isVerified: true });
        expect(saved[0].requiresManualReview).toBeUndefined();
      }
    });

    it('an admin without restaurants.approve cannot change status / isVerified / isFeatured, but may resend unchanged values', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({
          _id: id(),
          status: 'open',
          isVerified: false,
          isFeatured: false,
        }),
      );
      const editor = admin('restaurants.update');
      for (const change of [
        { status: 'closed' },
        { isVerified: true },
        { isFeatured: true },
      ]) {
        await expect(service.update(id(), change, editor)).rejects.toThrow(
          'restaurants.approve',
        );
      }
      expect(restaurantModel.findByIdAndUpdate).not.toHaveBeenCalled();
      await service.update(
        id(),
        { tenQuan: 'Tên mới', status: 'open', isVerified: false },
        editor,
      );
      expect(restaurantModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      await service.update(
        id(),
        { status: 'closed' },
        admin('restaurants.update', 'restaurants.approve'),
      );
      expect(restaurantModel.findByIdAndUpdate).toHaveBeenCalledTimes(2);
    });

    it('an admin without restaurants.update cannot edit any restaurant (defence behind the guard)', async () => {
      restaurantModel.findById.mockReturnValue(
        chain({ _id: id(), status: 'open' }),
      );
      await expect(
        service.update(id(), { tenQuan: 'X' }, admin('restaurants.read')),
      ).rejects.toThrow('restaurants.update');
    });
  });

  describe('owner isolation on writes', () => {
    it('lets an owner change its own restaurant and menu, never another owner one', async () => {
      const mine = {
        _id: id(),
        status: 'open',
        ownerId: new Types.ObjectId(OWNER_A.userId),
      };
      restaurantModel.findById.mockReturnValue(chain(mine));
      await expect(
        service.update(mine._id, { tenQuan: 'Của tôi' }, OWNER_A),
      ).resolves.toBeDefined();
      await expect(
        service.update(mine._id, { tenQuan: 'Không phải của tôi' }, OWNER_B),
      ).rejects.toThrow('You do not own this restaurant');
      menuItemModel.findById.mockReturnValue(
        chain({ _id: id(), restaurantId: mine._id }),
      );
      await expect(
        service.updateMenuItem(id(), { price: 1000 }, OWNER_B),
      ).rejects.toThrow('You do not own this restaurant');
      await expect(service.deleteMenuItem(id(), OWNER_B)).rejects.toThrow(
        'You do not own this restaurant',
      );
      await expect(
        service.updateMenuItem(id(), { price: 1000 }, OWNER_A),
      ).resolves.toBeDefined();
    });

    it('requires the matching menu permission for an admin on any restaurant', async () => {
      const someones = {
        _id: id(),
        ownerId: new Types.ObjectId(OWNER_A.userId),
      };
      restaurantModel.findById.mockReturnValue(chain(someones));
      menuItemModel.findById.mockReturnValue(
        chain({ _id: id(), restaurantId: someones._id }),
      );
      await expect(
        service.updateMenuItem(id(), { price: 1 }, admin('menu.create')),
      ).rejects.toThrow('menu.update');
      await expect(
        service.deleteMenuItem(id(), admin('menu.update')),
      ).rejects.toThrow('menu.delete');
      await expect(
        service.updateMenuItem(id(), { price: 1 }, admin('menu.update')),
      ).resolves.toBeDefined();
      await expect(
        service.deleteMenuItem(id(), admin('menu.delete')),
      ).resolves.toBeDefined();
    });
  });

  describe('data-quality decisions', () => {
    it('approve needs data_quality.approve and reject needs data_quality.reject', async () => {
      await expect(
        service.reviewRestaurant(
          id(),
          'approve',
          undefined,
          admin('data_quality.reject'),
        ),
      ).rejects.toThrow('data_quality.approve');
      await expect(
        service.reviewRestaurant(
          id(),
          'reject',
          'Sai địa chỉ',
          admin('data_quality.approve'),
        ),
      ).rejects.toThrow('data_quality.reject');
      await expect(
        service.reviewRestaurant(
          id(),
          'approve',
          undefined,
          admin('data_quality.preview'),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.reviewRestaurant(id(), 'approve', undefined, OWNER_A),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(auditLogModel.create).not.toHaveBeenCalled();
    });
  });
});
