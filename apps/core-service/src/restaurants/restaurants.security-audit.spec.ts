import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { HttpService } from '@nestjs/axios';
import { Types } from 'mongoose';
import { RestaurantsController } from './restaurants.controller';
import { RestaurantsService } from './restaurants.service';

describe('M11.1 Security Audit Regressions (JWT Verification, Owner AuthZ, Legacy Menu Projection)', () => {
  const TEST_JWT_SECRET = 'm11-1-test-only-jwt-secret-32chars!!';
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.INTERNAL_AI_KEY = 'm11-1-test-only-ai-key-32chars!!!!';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('P1-1: Cryptographic JWT verification on optional-auth discovery & chat endpoints', () => {
    const jwtService = new JwtService({
      secret: TEST_JWT_SECRET,
      signOptions: {
        issuer: 'gastrowise-auth',
        audience: 'gastrowise-api',
        expiresIn: '1h',
      },
    });

    it('rejects forged/unsigned/wrong-secret JWTs and treats caller as anonymous on /recommended and /chat', async () => {
      const mockService = {
        getPersonalizedRecommendations: jest.fn().mockResolvedValue([]),
        chatWithAI: jest.fn().mockResolvedValue({ reply: 'ok' }),
      };
      const controller = new RestaurantsController(
        mockService as any,
        jwtService,
      );

      // Crafted unsigned JWT with spoofed victim sub
      const header = Buffer.from(
        JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
      ).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({ sub: 'victim-user-id', role: 'user' }),
      ).toString('base64url');
      const forgedToken = `${header}.${payload}.invalid-signature`;

      // Wrong-secret JWT
      const wrongSecretToken = jwtService.sign(
        { sub: 'victim-user-id', role: 'user' },
        { secret: 'wrong-secret-key' },
      );

      // Valid signed JWT
      const validToken = jwtService.sign({
        sub: '6740000000000000000000a1',
        role: 'user',
      });

      await controller.getPersonalizedRecommendations(
        { headers: { authorization: `Bearer ${forgedToken}` } },
        '10.77',
        '106.70',
      );
      expect(mockService.getPersonalizedRecommendations).toHaveBeenLastCalledWith(
        undefined,
        '10.77',
        '106.70',
        undefined,
        10,
      );

      await controller.chat(
        { headers: { authorization: `Bearer ${wrongSecretToken}` } },
        { message: 'Tìm phở ngon' } as any,
      );
      expect(mockService.chatWithAI).toHaveBeenLastCalledWith(
        'Tìm phở ngon',
        undefined,
        undefined,
        undefined,
      );

      await controller.getPersonalizedRecommendations(
        { headers: { authorization: `Bearer ${validToken}` } },
        '10.77',
        '106.70',
      );
      expect(mockService.getPersonalizedRecommendations).toHaveBeenLastCalledWith(
        '6740000000000000000000a1',
        '10.77',
        '106.70',
        undefined,
        10,
      );
    });
  });

  describe('P1-2: Fail-closed restaurant & menu item ownership for owner role', () => {
    const ownerA = new Types.ObjectId().toHexString();
    const ownerB = new Types.ObjectId().toHexString();
    const adminId = new Types.ObjectId().toHexString();
    const restId = new Types.ObjectId().toHexString();
    const menuId = new Types.ObjectId().toHexString();

    function buildMocks(ownerIdValue: any) {
      const restaurantDoc = {
        _id: new Types.ObjectId(restId),
        tenQuan: 'Phở Owner A',
        ownerId: ownerIdValue,
      };
      const menuDoc = {
        _id: new Types.ObjectId(menuId),
        restaurantId: new Types.ObjectId(restId),
        name: 'Phở Tái',
        price: 75000,
      };

      const restaurantModel: any = Object.assign(
        jest.fn().mockImplementation((payload: any) => ({
          ...payload,
          save: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), ...payload }),
        })),
        {
          findById: jest.fn().mockReturnValue({
            lean: jest.fn().mockImplementation(() => {
              const p: any = Promise.resolve(restaurantDoc);
              p.exec = jest.fn().mockResolvedValue(restaurantDoc);
              return p;
            }),
            exec: jest.fn().mockResolvedValue(restaurantDoc),
          }),
          findOne: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue(restaurantDoc),
            }),
          }),
          findByIdAndUpdate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(restaurantDoc),
          }),
        },
      );

      const menuItemModel: any = Object.assign(
        jest.fn().mockImplementation((payload: any) => ({
          ...payload,
          save: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), ...payload }),
        })),
        {
          findById: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue(menuDoc),
            }),
          }),
          findByIdAndUpdate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(menuDoc),
          }),
          findByIdAndDelete: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(menuDoc),
          }),
        },
      );

      const service = new RestaurantsService(
        restaurantModel,
        menuItemModel,
        {} as HttpService,
      );
      return { service, restaurantModel, menuItemModel };
    }

    it('binds ownerId and strips admin-only badges when owner creates a restaurant', async () => {
      const { service } = buildMocks(new Types.ObjectId(ownerA));
      const created: any = await service.create(
        { tenQuan: 'Quán Mới', isVerified: true, isFeatured: true },
        { userId: ownerA, role: 'owner' },
      );
      expect(String(created.ownerId)).toBe(ownerA);
      expect(created.isVerified).toBeUndefined();
      expect(created.isFeatured).toBeUndefined();
    });

    it('allows restaurant owner to update own restaurant & manage own menu items', async () => {
      const { service } = buildMocks(new Types.ObjectId(ownerA));
      await expect(
        service.update(restId, { tenQuan: 'Updated' }, { userId: ownerA, role: 'owner' }),
      ).resolves.toBeDefined();
      await expect(
        service.createMenuItem(restId, { name: 'Món mới', price: 50000 }, { userId: ownerA, role: 'owner' }),
      ).resolves.toBeDefined();
      await expect(
        service.updateMenuItem(menuId, { price: 80000 }, { userId: ownerA, role: 'owner' }),
      ).resolves.toBeDefined();
      await expect(
        service.deleteMenuItem(menuId, { userId: ownerA, role: 'owner' }),
      ).resolves.toBeDefined();
    });

    it('denies cross-owner mutations, missing actor ID, and unowned restaurants with ForbiddenException (403)', async () => {
      // Cross-owner (Owner B targeting Owner A's restaurant)
      const { service: sCross, restaurantModel: rCross, menuItemModel: mCross } =
        buildMocks(new Types.ObjectId(ownerA));

      await expect(
        sCross.update(restId, { tenQuan: 'Hijack' }, { userId: ownerB, role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        sCross.createMenuItem(restId, { name: 'Injected', price: 1 }, { userId: ownerB, role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        sCross.updateMenuItem(menuId, { price: 1 }, { userId: ownerB, role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        sCross.deleteMenuItem(menuId, { userId: ownerB, role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);

      expect(rCross.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(mCross.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(mCross.findByIdAndDelete).not.toHaveBeenCalled();

      // Missing actor identity -> fail closed
      await expect(
        sCross.update(restId, { tenQuan: 'NoActor' }, { userId: '', role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);

      // Unowned restaurant (ownerId missing) -> fail closed for non-admin owner
      const { service: sUnowned } = buildMocks(undefined);
      await expect(
        sUnowned.update(restId, { tenQuan: 'Takeover' }, { userId: ownerA, role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        sUnowned.deleteMenuItem(menuId, { userId: ownerA, role: 'owner' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('preserves explicit admin RBAC (with the matching permissions) across owned and unowned restaurants and menu items', async () => {
      // [RBAC] admin may act on any restaurant only with the matching permission.
      const adminWithPermissions = {
        userId: adminId,
        role: 'admin',
        permissions: [
          'restaurants.update',
          'restaurants.approve',
          'menu.create',
          'menu.update',
          'menu.delete',
        ],
      };
      const { service } = buildMocks(undefined);
      await expect(
        service.update(restId, { isVerified: true }, adminWithPermissions),
      ).resolves.toBeDefined();
      await expect(
        service.createMenuItem(
          restId,
          { name: 'Admin Dish', price: 60000 },
          adminWithPermissions,
        ),
      ).resolves.toBeDefined();
      await expect(
        service.updateMenuItem(menuId, { price: 70000 }, adminWithPermissions),
      ).resolves.toBeDefined();
      await expect(
        service.deleteMenuItem(menuId, adminWithPermissions),
      ).resolves.toBeDefined();
    });

    it('preserves super_admin admin RBAC without inheriting business ownerId on create', async () => {
      const { service } = buildMocks(undefined);
      const created = (await service.create(
        { tenQuan: 'System Curated Spot', isVerified: true, isFeatured: true },
        { userId: adminId, role: 'super_admin' },
      )) as unknown as {
        ownerId?: unknown;
        isVerified?: boolean;
        isFeatured?: boolean;
      };
      expect(created.ownerId).toBeUndefined();
      expect(created.isVerified).toBe(true);
      expect(created.isFeatured).toBe(true);

      await expect(
        service.update(
          restId,
          { isVerified: true },
          { userId: adminId, role: 'super_admin' },
        ),
      ).resolves.toBeDefined();
      await expect(
        service.createMenuItem(
          restId,
          { name: 'Super Admin Dish', price: 60000 },
          { userId: adminId, role: 'super_admin' },
        ),
      ).resolves.toBeDefined();
      await expect(
        service.updateMenuItem(
          menuId,
          { price: 70000 },
          { userId: adminId, role: 'super_admin' },
        ),
      ).resolves.toBeDefined();
      await expect(
        service.deleteMenuItem(menuId, {
          userId: adminId,
          role: 'super_admin',
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('P1-3: Legacy menu endpoints apply DISH_PUBLIC_PROJECTION to prevent internal metadata leaks', () => {
    it('selects DISH_PUBLIC_PROJECTION in getMenuWithMeta and getAllMenuItemsWithMeta', async () => {
      const selectSpy = jest.fn().mockReturnThis();
      const chain: any = {
        select: selectSpy,
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      const restId = new Types.ObjectId().toHexString();
      const restaurantModel: any = {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue({ _id: restId, tenQuan: 'Phở' }),
          }),
          exec: jest.fn().mockResolvedValue({ _id: restId, tenQuan: 'Phở' }),
        }),
      };
      const menuItemModel: any = {
        find: jest.fn().mockReturnValue(chain),
        countDocuments: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(0),
        }),
      };
      const service = new RestaurantsService(
        restaurantModel,
        menuItemModel,
        {} as HttpService,
      );

      await service.getMenuWithMeta(restId);
      await service.getAllMenuItemsWithMeta();

      expect(selectSpy).toHaveBeenCalledTimes(2);
      for (const call of selectSpy.mock.calls) {
        expect(call[0]).toContain('-sourceMetadata');
        expect(call[0]).toContain('-externalSourceId');
        expect(call[0]).toContain('-ingestionBatchId');
      }
    });
  });
});
