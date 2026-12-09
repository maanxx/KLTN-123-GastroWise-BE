/**
 * [RBAC] HTTP-level integration: real Nest app, real JwtStrategy (user loaded
 * from the "database" on every request), real JwtAuthGuard / RolesGuard /
 * PermissionsGuard, the production ValidationPipe, and the REAL UsersService
 * running on an in-memory user model. Restaurant/review/contact services are
 * mocked: their own authorization logic is covered by service-level specs.
 */
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UsersController } from '../users/users.controller';
import { UsersService } from '../users/users.service';
import { AdminPermissionsController } from '../users/admin-permissions.controller';
import { RestaurantsController } from '../restaurants/restaurants.controller';
import { AdminRestaurantsController } from '../restaurants/admin-restaurants.controller';
import { RestaurantsService } from '../restaurants/restaurants.service';
import { ReviewsController } from '../reviews/reviews.controller';
import { AdminReviewsController } from '../reviews/admin-reviews.controller';
import { ReviewsService } from '../reviews/reviews.service';
import { ContactsController } from '../contacts/contacts.controller';
import { ContactsService } from '../contacts/contacts.service';
import { ADMIN_PERMISSIONS } from '@shared/rbac';

const JWT_SECRET = 'rbac-http-integration-secret-not-a-real-key';

async function dispatchHttp(
  expressApp: any,
  method: string,
  url: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method.toUpperCase();
  req.url = url;
  req.headers = { host: '127.0.0.1' };
  if (options.token) {
    req.headers.authorization = `Bearer ${options.token}`;
  }
  let payload: Buffer | null = null;
  if (options.body !== undefined) {
    payload = Buffer.from(JSON.stringify(options.body), 'utf8');
    req.headers['content-type'] = 'application/json';
    req.headers['content-length'] = String(payload.length);
  }
  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  return new Promise((resolve, reject) => {
    res.write = ((chunk: any, ...rest: any[]) => {
      if (chunk)
        chunks.push(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)),
        );
      return origWrite(chunk, ...rest);
    }) as any;
    res.end = ((chunk?: any, ...rest: any[]) => {
      if (chunk)
        chunks.push(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)),
        );
      const out = origEnd(chunk, ...rest);
      const raw = Buffer.concat(chunks).toString('utf8');
      const sep = raw.indexOf('\r\n\r\n');
      const text =
        sep >= 0 && raw.startsWith('HTTP/') ? raw.slice(sep + 4) : raw;
      let body: any = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      socket.destroy();
      resolve({ status: res.statusCode, body });
      return out;
    }) as any;
    res.on('error', reject);
    expressApp(req, res);
    if (payload) req.push(payload);
    req.push(null);
  });
}

/** Minimal in-memory stand-in for the Mongoose User model used by UsersService. */
function createInMemoryUserModel() {
  const store = new Map<string, any>();
  const clone = (doc: any) =>
    doc ? { ...doc, permissions: [...(doc.permissions || [])] } : null;
  const query = (resolve: () => any) => {
    const q: any = {};
    q.select = () => q;
    q.lean = () => q;
    q.sort = () => q;
    q.skip = () => q;
    q.limit = () => q;
    q.exec = async () => resolve();
    return q;
  };
  const Model: any = function (this: any, data: any) {
    const doc = {
      _id: new Types.ObjectId(),
      role: 'user',
      status: 'active',
      permissions: [],
      ...data,
    };
    this.save = async () => {
      store.set(String(doc._id), doc);
      return clone(doc);
    };
  };
  Model.store = store;
  Model.findById = (id: string) => query(() => clone(store.get(String(id))));
  Model.findByIdAndUpdate = (id: string, update: any) =>
    query(() => {
      const doc = store.get(String(id));
      if (!doc) return null;
      // Like Mongoose: keys whose value is undefined are not written.
      const changes = update.$set ? update.$set : update;
      for (const [key, value] of Object.entries(changes)) {
        if (value !== undefined) doc[key] = value;
      }
      return clone(doc);
    });
  Model.findByIdAndDelete = (id: string) =>
    query(() => {
      const doc = store.get(String(id));
      store.delete(String(id));
      return clone(doc);
    });
  Model.find = () => query(() => [...store.values()].map(clone));
  Model.countDocuments = () => query(() => store.size);
  return Model;
}

describe('[RBAC] Core HTTP authorization matrix', () => {
  let app: INestApplication;
  let http: any;
  let userModel: any;
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const restaurantsService = {
    findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    findOne: jest.fn().mockResolvedValue({ id: 'r1' }),
    create: jest.fn().mockResolvedValue({ id: 'r-new' }),
    update: jest.fn().mockResolvedValue({ id: 'r1' }),
    remove: jest.fn().mockResolvedValue({ deleted: true }),
    createMenuItem: jest.fn().mockResolvedValue({ id: 'm-new' }),
    updateMenuItem: jest.fn().mockResolvedValue({ id: 'm1' }),
    deleteMenuItem: jest.fn().mockResolvedValue({ deleted: true }),
    validateDataQuality: jest.fn().mockResolvedValue({ ok: true }),
    getReviewQueue: jest.fn().mockResolvedValue({ data: [] }),
    getReviewHistory: jest.fn().mockResolvedValue([]),
    reviewRestaurant: jest.fn().mockResolvedValue({ ok: true }),
    syncInteractionsToAi: jest.fn().mockResolvedValue({ ok: true }),
    findAdminRestaurants: jest.fn().mockResolvedValue({ data: [] }),
    findAdminMenuItems: jest.fn().mockResolvedValue({ data: [] }),
  };
  const reviewDocs = new Map<string, any>();
  const reviewsService = {
    getAllReviews: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    getReviewStats: jest.fn().mockResolvedValue({ total: 0 }),
    deleteReview: jest.fn().mockResolvedValue({ deleted: true }),
    updateReview: jest.fn().mockResolvedValue({ updated: true }),
    updateAllReviewsSentiment: jest.fn().mockResolvedValue({ ok: true }),
    reviewModel: {
      findById: (id: string) => ({
        exec: async () => reviewDocs.get(id) || null,
      }),
    },
  };
  const contactsService = {
    findAll: jest.fn().mockResolvedValue([]),
    updateStatus: jest.fn().mockResolvedValue({ ok: true }),
    remove: jest.fn().mockResolvedValue({ deleted: true }),
    create: jest.fn().mockResolvedValue({ ok: true }),
  };

  const seed = (key: string, role: string, permissions: string[] = []) => {
    const _id = new Types.ObjectId();
    userModel.store.set(String(_id), {
      _id,
      username: key,
      email: `${key}@local.gastrowise.test`,
      role,
      status: 'active',
      permissions,
    });
    ids[key] = String(_id);
  };
  const setPermissions = (key: string, permissions: string[]) => {
    userModel.store.get(ids[key]).permissions = permissions;
  };
  const call = (
    who: string | undefined,
    method: string,
    url: string,
    body?: unknown,
  ) =>
    dispatchHttp(http, method, url, {
      token: who ? tokens[who] : undefined,
      body,
    });

  beforeAll(async () => {
    userModel = createInMemoryUserModel();
    const usersService = new UsersService(userModel);
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule,
        JwtModule.register({
          secret: JWT_SECRET,
          signOptions: {
            issuer: 'gastrowise-auth',
            audience: 'gastrowise-api',
            expiresIn: '1h',
          },
        }),
      ],
      controllers: [
        UsersController,
        AdminPermissionsController,
        RestaurantsController,
        AdminRestaurantsController,
        ReviewsController,
        AdminReviewsController,
        ContactsController,
      ],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET }) },
        { provide: UsersService, useValue: usersService },
        { provide: RestaurantsService, useValue: restaurantsService },
        { provide: ReviewsService, useValue: reviewsService },
        { provide: ContactsService, useValue: contactsService },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.setGlobalPrefix('api/v1');
    await app.init();
    http = app.getHttpAdapter().getInstance();

    seed('super', 'super_admin');
    seed('super2', 'super_admin');
    seed('admin', 'admin');
    seed('admin2', 'admin');
    seed('ownerA', 'owner');
    seed('ownerB', 'owner');
    seed('userA', 'user');
    seed('userB', 'user');
    const jwt = app.get(JwtService);
    for (const key of Object.keys(ids)) {
      const doc = userModel.store.get(ids[key]);
      tokens[key] = await jwt.signAsync({
        sub: ids[key],
        email: doc.email,
        role: doc.role,
      });
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    setPermissions('admin', []);
    setPermissions('admin2', []);
    for (const key of ['ownerA', 'ownerB', 'userA', 'userB']) {
      const doc = userModel.store.get(ids[key]);
      if (doc) {
        doc.role = key.startsWith('owner') ? 'owner' : 'user';
        doc.status = 'active';
      }
    }
    jest.clearAllMocks();
  });

  describe('permission inheritance', () => {
    it('super_admin reaches every admin endpoint without stored permissions', async () => {
      for (const [method, url] of [
        ['GET', '/api/v1/users'],
        ['GET', '/api/v1/contacts'],
        ['GET', '/api/v1/admin/reviews'],
        ['GET', '/api/v1/admin/restaurants'],
        ['GET', '/api/v1/admin/menu-items'],
        ['GET', '/api/v1/admin/permissions'],
        ['GET', '/api/v1/restaurants/admin/review-queue'],
        ['POST', '/api/v1/restaurants/recommender/sync-cf'],
      ]) {
        expect([
          method,
          url,
          (await call('super', method, url)).status,
        ]).toEqual([method, url, method === 'POST' ? 201 : 200]);
      }
    });

    it('an admin starts with no permissions (no default grant) and gets 403 everywhere', async () => {
      for (const [method, url] of [
        ['GET', '/api/v1/users'],
        ['GET', '/api/v1/contacts'],
        ['GET', '/api/v1/admin/reviews'],
        ['GET', '/api/v1/admin/restaurants'],
        ['GET', '/api/v1/admin/menu-items'],
        ['GET', '/api/v1/restaurants/admin/review-queue'],
        ['POST', '/api/v1/restaurants/recommender/sync-cf'],
        ['DELETE', `/api/v1/restaurants/${new Types.ObjectId()}`],
      ]) {
        const res = await call('admin', method, url);
        expect([method, url, res.status]).toEqual([method, url, 403]);
        expect(JSON.stringify(res.body)).toContain('Missing permission');
      }
      expect(restaurantsService.remove).not.toHaveBeenCalled();
    });
  });

  describe('missing permission', () => {
    it('grants exactly what was granted: read does not imply write', async () => {
      setPermissions('admin', [
        'users.read',
        'contacts.read',
        'restaurants.read',
      ]);
      expect((await call('admin', 'GET', '/api/v1/users')).status).toBe(200);
      expect((await call('admin', 'GET', '/api/v1/contacts')).status).toBe(200);
      expect(
        (await call('admin', 'GET', '/api/v1/admin/restaurants')).status,
      ).toBe(200);
      expect(
        (
          await call(
            'admin',
            'PATCH',
            `/api/v1/contacts/${new Types.ObjectId()}`,
            { status: 'resolved' },
          )
        ).status,
      ).toBe(403);
      expect(
        (await call('admin', 'DELETE', `/api/v1/users/${ids.userA}`)).status,
      ).toBe(403);
      expect(
        (
          await call(
            'admin',
            'PATCH',
            `/api/v1/restaurants/${new Types.ObjectId()}`,
            { tenQuan: 'X' },
          )
        ).status,
      ).toBe(403);
      expect(
        (await call('admin', 'GET', '/api/v1/admin/menu-items')).status,
      ).toBe(403);
      expect(restaurantsService.update).not.toHaveBeenCalled();
    });

    it('passes the stored permissions down to the service actor', async () => {
      setPermissions('admin', ['restaurants.update']);
      const id = String(new Types.ObjectId());
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/restaurants/${id}`, {
            tenQuan: 'Quán A',
          })
        ).status,
      ).toBe(200);
      expect(restaurantsService.update).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ tenQuan: 'Quán A' }),
        {
          userId: ids.admin,
          role: 'admin',
          permissions: ['restaurants.update'],
        },
      );
    });

    it('revocation takes effect on the next request with the same token', async () => {
      setPermissions('admin', ['users.read']);
      expect((await call('admin', 'GET', '/api/v1/users')).status).toBe(200);
      setPermissions('admin', []);
      expect((await call('admin', 'GET', '/api/v1/users')).status).toBe(403);
    });

    it('permissions stop working when the account is demoted', async () => {
      const res = await call(
        'super',
        'PATCH',
        `/api/v1/users/${ids.admin2}/permissions`,
        { permissions: ['users.read'] },
      );
      expect(res.status).toBe(200);
      expect((await call('admin2', 'GET', '/api/v1/users')).status).toBe(200);
      expect(
        (
          await call('super', 'PATCH', `/api/v1/users/${ids.admin2}`, {
            role: 'user',
          })
        ).status,
      ).toBe(200);
      expect(userModel.store.get(ids.admin2).permissions).toEqual([]);
      expect((await call('admin2', 'GET', '/api/v1/users')).status).toBe(403);
      // promoted again: old permissions do not come back
      expect(
        (
          await call('super', 'PATCH', `/api/v1/users/${ids.admin2}`, {
            role: 'admin',
          })
        ).status,
      ).toBe(200);
      expect((await call('admin2', 'GET', '/api/v1/users')).status).toBe(403);
    });
  });

  describe('privilege escalation', () => {
    it('only super_admin can grant permissions; an admin cannot grant itself anything', async () => {
      setPermissions('admin', [...ADMIN_PERMISSIONS]);
      for (const target of ['admin', 'admin2']) {
        const res = await call(
          'admin',
          'PATCH',
          `/api/v1/users/${ids[target]}/permissions`,
          { permissions: [...ADMIN_PERMISSIONS] },
        );
        expect(res.status).toBe(403);
      }
      setPermissions('admin', ['users.manage']);
      // the permissions field is not part of the user DTO: stripped by the whitelist
      const sneaky = await call(
        'admin',
        'PATCH',
        `/api/v1/users/${ids.admin}`,
        { firstName: 'A', permissions: [...ADMIN_PERMISSIONS] },
      );
      expect(sneaky.status).toBe(200);
      expect(userModel.store.get(ids.admin).permissions).toEqual([
        'users.manage',
      ]);
      const sneakyOther = await call(
        'admin',
        'PATCH',
        `/api/v1/users/${ids.userA}`,
        { permissions: ['users.manage'] },
      );
      expect(sneakyOther.status).toBe(200);
      expect(userModel.store.get(ids.userA).permissions).toEqual([]);
    });

    it('super_admin grants only valid permissions and only to admin accounts', async () => {
      expect(
        (
          await call(
            'super',
            'PATCH',
            `/api/v1/users/${ids.admin}/permissions`,
            { permissions: ['menu.read', 'permissions.manage'] },
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await call(
            'super',
            'PATCH',
            `/api/v1/users/${ids.admin}/permissions`,
            { permissions: ['menu.read', 'menu.read'] },
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await call(
            'super',
            'PATCH',
            `/api/v1/users/${ids.userA}/permissions`,
            { permissions: ['menu.read'] },
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await call(
            'super',
            'PATCH',
            `/api/v1/users/${ids.ownerA}/permissions`,
            { permissions: ['menu.read'] },
          )
        ).status,
      ).toBe(400);
      const ok = await call(
        'super',
        'PATCH',
        `/api/v1/users/${ids.admin}/permissions`,
        { permissions: ['users.read', 'menu.read'] },
      );
      expect(ok.status).toBe(200);
      expect(ok.body.permissions).toEqual(['menu.read', 'users.read']);
      expect(ok.body.password).toBeUndefined();
    });

    it('an admin with users.manage cannot create, promote or touch admin / super_admin accounts', async () => {
      setPermissions('admin', ['users.manage', 'users.read']);
      const create = (role: string) =>
        call('admin', 'POST', '/api/v1/users', {
          username: `new_${role}_${Date.now()}`,
          email: `new_${role}_${Date.now()}@local.gastrowise.test`,
          password: 'Str0ng!Passw0rd',
          role,
        });
      expect((await create('admin')).status).toBe(403);
      expect((await create('super_admin')).status).toBe(403);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.userA}`, {
            role: 'admin',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.userA}`, {
            role: 'super_admin',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.admin2}`, {
            status: 'banned',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.super}`, {
            firstName: 'X',
          })
        ).status,
      ).toBe(403);
      expect(
        (await call('admin', 'DELETE', `/api/v1/users/${ids.admin2}`)).status,
      ).toBe(403);
      expect(
        (await call('admin', 'DELETE', `/api/v1/users/${ids.super}`)).status,
      ).toBe(403);
      expect(userModel.store.get(ids.userA).role).toBe('user');
      expect(userModel.store.get(ids.admin2).status).toBe('active');
      expect(userModel.store.has(ids.super)).toBe(true);
    });

    it('an admin with users.manage manages user/owner accounts', async () => {
      setPermissions('admin', ['users.manage']);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.userA}`, {
            role: 'owner',
          })
        ).status,
      ).toBe(200);
      expect(userModel.store.get(ids.userA).role).toBe('owner');
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.ownerB}`, {
            status: 'banned',
          })
        ).status,
      ).toBe(200);
      expect(userModel.store.get(ids.ownerB).status).toBe('banned');
    });

    it('nobody changes their own role or status, and nobody deletes themselves', async () => {
      setPermissions('admin', ['users.manage']);
      for (const who of ['admin', 'super']) {
        const otherRole = who === 'super' ? 'user' : 'super_admin';
        expect(
          (
            await call(who, 'PATCH', `/api/v1/users/${ids[who]}`, {
              role: otherRole,
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await call(who, 'PATCH', `/api/v1/users/${ids[who]}`, {
              status: 'banned',
            })
          ).status,
        ).toBe(403);
        expect(
          (await call(who, 'DELETE', `/api/v1/users/${ids[who]}`)).status,
        ).toBe(403);
      }
      // resending unchanged values (edit forms) and profile fields still work
      const sameRole = await call(
        'admin',
        'PATCH',
        `/api/v1/users/${ids.admin}`,
        { role: 'admin', status: 'active', firstName: 'Minh' },
      );
      expect(sameRole.status).toBe(200);
      expect(userModel.store.get(ids.admin).role).toBe('admin');
    });

    it('a forged role claim in the token is ignored (role comes from the database)', async () => {
      const jwt = app.get(JwtService);
      const forged = await jwt.signAsync({
        sub: ids.userB,
        email: 'userB@local.gastrowise.test',
        role: 'super_admin',
      });
      expect(
        (await dispatchHttp(http, 'GET', '/api/v1/users', { token: forged }))
          .status,
      ).toBe(403);
      expect(
        (
          await dispatchHttp(http, 'GET', '/api/v1/admin/permissions', {
            token: forged,
          })
        ).status,
      ).toBe(403);
    });

    it('super_admin can manage another super_admin', async () => {
      expect(
        (
          await call('super', 'PATCH', `/api/v1/users/${ids.super2}`, {
            firstName: 'Second',
          })
        ).status,
      ).toBe(200);
    });
  });

  describe('cross-user access', () => {
    it('a user or owner only reads and updates its own account', async () => {
      expect(
        (await call('userA', 'GET', `/api/v1/users/${ids.userA}`)).status,
      ).toBe(200);
      expect(
        (await call('userA', 'GET', `/api/v1/users/${ids.userB}`)).status,
      ).toBe(403);
      expect(
        (await call('ownerA', 'GET', `/api/v1/users/${ids.ownerB}`)).status,
      ).toBe(403);
      expect(
        (
          await call('userA', 'PATCH', `/api/v1/users/${ids.userB}`, {
            firstName: 'X',
          })
        ).status,
      ).toBe(403);
      expect(
        (await call('admin', 'GET', `/api/v1/users/${ids.userB}`)).status,
      ).toBe(403);
      setPermissions('admin', ['users.read']);
      expect(
        (await call('admin', 'GET', `/api/v1/users/${ids.userB}`)).status,
      ).toBe(200);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/users/${ids.userB}`, {
            firstName: 'X',
          })
        ).status,
      ).toBe(403);
    });

    it('a user cannot escalate through its own profile (role/status silently ignored, as before)', async () => {
      const res = await call('userA', 'PATCH', `/api/v1/users/${ids.userA}`, {
        firstName: 'An',
        role: 'super_admin',
        status: 'active',
      });
      expect(res.status).toBe(200);
      expect(userModel.store.get(ids.userA).role).toBe('user');
      expect(res.body.firstName).toBe('An');
    });

    it('review moderation of someone else requires reviews.moderate; authors keep their own', async () => {
      const reviewId = String(new Types.ObjectId());
      reviewDocs.set(reviewId, { _id: reviewId, userId: ids.userA });
      expect(
        (await call('userB', 'DELETE', `/api/v1/reviews/${reviewId}`)).status,
      ).toBe(403);
      expect(
        (await call('ownerA', 'DELETE', `/api/v1/reviews/${reviewId}`)).status,
      ).toBe(403);
      expect(
        (await call('admin', 'DELETE', `/api/v1/reviews/${reviewId}`)).status,
      ).toBe(403);
      expect(
        (
          await call('admin', 'PATCH', `/api/v1/reviews/${reviewId}`, {
            content: 'x',
          })
        ).status,
      ).toBe(403);
      expect(reviewsService.deleteReview).not.toHaveBeenCalled();
      setPermissions('admin', ['reviews.moderate']);
      expect(
        (await call('admin', 'DELETE', `/api/v1/reviews/${reviewId}`)).status,
      ).toBe(200);
      expect(
        (await call('userA', 'DELETE', `/api/v1/reviews/${reviewId}`)).status,
      ).toBe(200);
      expect(
        (await call('super', 'DELETE', `/api/v1/reviews/${reviewId}`)).status,
      ).toBe(200);
    });
  });

  describe('owner isolation (guard level)', () => {
    it('lets an owner into owner-scoped endpoints only, with its own identity', async () => {
      expect(
        (await call('ownerA', 'GET', '/api/v1/admin/restaurants')).status,
      ).toBe(200);
      expect(restaurantsService.findAdminRestaurants).toHaveBeenCalledWith(
        expect.anything(),
        { userId: ids.ownerA, role: 'owner', permissions: [] },
      );
      expect(
        (await call('ownerA', 'GET', '/api/v1/admin/menu-items')).status,
      ).toBe(200);
      const restId = String(new Types.ObjectId());
      expect(
        (
          await call('ownerA', 'PATCH', `/api/v1/restaurants/${restId}`, {
            tenQuan: 'Mine',
          })
        ).status,
      ).toBe(200);
      expect(restaurantsService.update).toHaveBeenCalledWith(
        restId,
        expect.anything(),
        { userId: ids.ownerA, role: 'owner', permissions: [] },
      );
      for (const [method, url] of [
        ['DELETE', `/api/v1/restaurants/${restId}`],
        ['GET', '/api/v1/admin/reviews'],
        ['GET', '/api/v1/users'],
        ['GET', '/api/v1/contacts'],
        ['GET', '/api/v1/restaurants/admin/review-queue'],
        ['PATCH', `/api/v1/restaurants/${restId}/review`],
        ['GET', '/api/v1/admin/permissions'],
      ]) {
        expect([
          method,
          url,
          (
            await call(
              'ownerA',
              method,
              url,
              method === 'PATCH' ? { decision: 'approve' } : undefined,
            )
          ).status,
        ]).toEqual([method, url, 403]);
      }
      expect(restaurantsService.remove).not.toHaveBeenCalled();
    });
  });

  describe('user cannot reach the Admin API', () => {
    it('returns 401 without a token and 403 for a user on every admin endpoint', async () => {
      const restId = String(new Types.ObjectId());
      const endpoints: Array<[string, string, unknown?]> = [
        ['GET', '/api/v1/users'],
        [
          'POST',
          '/api/v1/users',
          {
            username: 'x1',
            email: 'x1@local.gastrowise.test',
            password: 'Str0ng!Passw0rd',
          },
        ],
        ['DELETE', `/api/v1/users/${ids.userB}`],
        [
          'PATCH',
          `/api/v1/users/${ids.userA}/permissions`,
          { permissions: [] },
        ],
        ['GET', '/api/v1/admin/permissions'],
        ['GET', '/api/v1/admin/restaurants'],
        ['GET', '/api/v1/admin/menu-items'],
        ['GET', '/api/v1/admin/reviews'],
        ['GET', '/api/v1/contacts'],
        ['POST', '/api/v1/restaurants', { tenQuan: 'X' }],
        ['PATCH', `/api/v1/restaurants/${restId}`, { tenQuan: 'X' }],
        ['DELETE', `/api/v1/restaurants/${restId}`],
        [
          'POST',
          `/api/v1/restaurants/${restId}/menu`,
          { name: 'X', price: 1000 },
        ],
        ['GET', '/api/v1/restaurants/admin/review-queue'],
        ['POST', '/api/v1/restaurants/recommender/sync-cf'],
        ['POST', '/api/v1/reviews/migrate-sentiment'],
      ];
      for (const [method, url, body] of endpoints) {
        expect([
          method,
          url,
          (await call(undefined, method, url, body)).status,
        ]).toEqual([method, url, 401]);
        expect([
          method,
          url,
          (await call('userA', method, url, body)).status,
        ]).toEqual([method, url, 403]);
      }
    });
  });

  describe('public API compatibility', () => {
    it('keeps public discovery and review endpoints open without a token', async () => {
      expect((await call(undefined, 'GET', '/api/v1/restaurants')).status).toBe(
        200,
      );
      expect(restaurantsService.findAll.mock.calls[0][12]).toBeUndefined();
      expect(
        (
          await call(
            undefined,
            'GET',
            `/api/v1/restaurants/${new Types.ObjectId()}`,
          )
        ).status,
      ).toBe(200);
      expect((await call(undefined, 'GET', '/api/v1/reviews/all')).status).toBe(
        200,
      );
      expect(
        (await call(undefined, 'GET', '/api/v1/reviews/stats')).status,
      ).toBe(200);
      expect(
        (
          await call(undefined, 'POST', '/api/v1/contacts', {
            name: 'A',
            email: 'a@local.gastrowise.test',
            subject: 'Hi',
            message: 'Hello there',
          })
        ).status,
      ).not.toBe(401);
    });

    it('still serves an authenticated user the same public list (viewer has no permissions)', async () => {
      expect(
        (await call('userA', 'GET', '/api/v1/restaurants?status=all')).status,
      ).toBe(200);
      expect(restaurantsService.findAll.mock.calls[0][12]).toEqual({
        userId: ids.userA,
        role: 'user',
        permissions: [],
      });
    });

    it('profile reads stay compatible: role unchanged, permissions added as an extra field', async () => {
      const res = await call('userA', 'GET', `/api/v1/users/${ids.userA}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: ids.userA,
        role: 'user',
        status: 'active',
        permissions: [],
      });
      expect(res.body.password).toBeUndefined();
    });
  });
});
