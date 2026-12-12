import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import {
  BadRequestException,
  ForbiddenException,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { JwtStrategy } from '../auth/jwt.strategy';
import { UsersService } from '../users/users.service';
import { ReviewsController } from '../reviews/reviews.controller';
import { ReviewsService } from '../reviews/reviews.service';
import { Review } from '../reviews/schemas/review.schema';
import { Restaurant } from '../restaurants/schemas/restaurant.schema';
import { OwnerReviewsController } from './owner-reviews.controller';
import { OwnerReviewsService } from './owner-reviews.service';

/**
 * In-memory stand-ins for the Review and Restaurant Mongoose models, covering
 * only the query shapes OwnerReviewsService uses. Test-only helper.
 */

type Doc = Record<string, any>;

function matches(doc: Doc, filter: Doc): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      const ok = (cond as Doc[]).some((sub) => matches(doc, sub));
      if (!ok) return false;
      continue;
    }
    const value = doc[key];
    if (cond && typeof cond === 'object' && '$in' in cond) {
      if (!(cond.$in as unknown[]).some((v) => String(v) === String(value))) {
        return false;
      }
    } else if (cond && typeof cond === 'object' && '$regex' in cond) {
      if (!new RegExp(cond.$regex, cond.$options).test(String(value ?? ''))) {
        return false;
      }
    } else if (String(value) !== String(cond)) {
      return false;
    }
  }
  return true;
}

function query(run: (state: { skip: number; limit: number }) => any) {
  const state = { skip: 0, limit: Number.POSITIVE_INFINITY };
  const q: any = {};
  q.select = () => q;
  q.lean = () => q;
  q.populate = () => q;
  q.sort = () => q;
  q.skip = (n: number) => ((state.skip = n), q);
  q.limit = (n: number) => ((state.limit = n), q);
  q.exec = async () => run(state);
  return q;
}

function createInMemoryModel() {
  const store = new Map<string, Doc>();
  const clone = (doc: Doc | undefined) => (doc ? { ...doc } : null);
  const model: any = {
    store,
    calls: { findOneAndUpdate: [] as Array<[Doc, Doc]> },
    insert(doc: Doc) {
      const full = { _id: new Types.ObjectId(), ...doc };
      store.set(String(full._id), full);
      return full;
    },
    find: (filter: Doc = {}) =>
      query(({ skip, limit }) =>
        [...store.values()]
          .filter((d) => matches(d, filter))
          .slice(skip, skip + limit)
          .map(clone),
      ),
    countDocuments: (filter: Doc = {}) =>
      query(() => [...store.values()].filter((d) => matches(d, filter)).length),
    findById: (id: unknown) => query(() => clone(store.get(String(id)))),
    findOneAndUpdate: (filter: Doc, update: Doc) => {
      model.calls.findOneAndUpdate.push([filter, update]);
      return query(() => {
        const doc = [...store.values()].find((d) => matches(d, filter));
        if (!doc) return null;
        Object.assign(doc, update.$set || {});
        return clone(doc);
      });
    },
  };
  return model;
}

describe('OwnerReviewsService', () => {
  const ownerA = String(new Types.ObjectId());
  const ownerB = String(new Types.ObjectId());
  let reviews: any;
  let restaurants: any;
  let service: OwnerReviewsService;
  let rA1: any;
  let rA2: any;
  let rB: any;
  let reviewA1: any;
  let reviewB: any;

  beforeEach(() => {
    reviews = createInMemoryModel();
    restaurants = createInMemoryModel();
    service = new OwnerReviewsService(reviews, restaurants);
    rA1 = restaurants.insert({
      tenQuan: 'Quán A1',
      ownerId: new Types.ObjectId(ownerA),
    });
    rA2 = restaurants.insert({
      tenQuan: 'Quán A2',
      ownerId: new Types.ObjectId(ownerA),
    });
    rB = restaurants.insert({
      tenQuan: 'Quán B',
      ownerId: new Types.ObjectId(ownerB),
    });
    restaurants.insert({ tenQuan: 'Quán không chủ' });
    reviewA1 = reviews.insert({
      restaurantId: rA1._id,
      noiDung: 'Ngon lắm',
      userName: 'Lan',
      status: 'active',
      isFeatured: false,
      pinnedAt: null,
    });
    reviews.insert({
      restaurantId: rA2._id,
      noiDung: 'Hơi mặn',
      userName: 'Minh',
      status: 'hidden',
      isFeatured: false,
      pinnedAt: null,
    });
    reviewB = reviews.insert({
      restaurantId: rB._id,
      noiDung: 'Ngon (B)',
      userName: 'Hoa',
      status: 'active',
      isFeatured: false,
      pinnedAt: null,
    });
  });

  describe('listReviews', () => {
    it('returns only reviews of restaurants owned by the actor', async () => {
      const res = await service.listReviews(ownerA, {});
      expect(res.total).toBe(2);
      expect(res.data.map((r: any) => String(r.restaurantId)).sort()).toEqual(
        [String(rA1._id), String(rA2._id)].sort(),
      );
      expect(res).toMatchObject({ page: 1, limit: 10, totalPages: 1 });
    });

    it('returns an empty page (no sample reviews) for an owner without restaurants', async () => {
      const res = await service.listReviews(String(new Types.ObjectId()), {});
      expect(res).toEqual({
        data: [],
        total: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
      });
    });

    it('returns an empty page when owned restaurants have no reviews', async () => {
      const ownerC = String(new Types.ObjectId());
      restaurants.insert({
        tenQuan: 'Quán C',
        ownerId: new Types.ObjectId(ownerC),
      });
      const res = await service.listReviews(ownerC, {});
      expect(res.data).toEqual([]);
      expect(res.total).toBe(0);
    });

    it('filters by an owned restaurantId', async () => {
      const res = await service.listReviews(ownerA, {
        restaurantId: String(rA2._id),
      });
      expect(res.total).toBe(1);
      expect(String(res.data[0].restaurantId)).toBe(String(rA2._id));
    });

    it('rejects a restaurantId the actor does not own (403)', async () => {
      await expect(
        service.listReviews(ownerA, { restaurantId: String(rB._id) }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.listReviews(ownerA, {
          restaurantId: String(new Types.ObjectId()),
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('filters by status and escapes the search text', async () => {
      expect(
        (await service.listReviews(ownerA, { status: 'hidden' })).total,
      ).toBe(1);
      expect((await service.listReviews(ownerA, { status: 'all' })).total).toBe(
        2,
      );
      expect(
        (await service.listReviews(ownerA, { search: 'ngon' })).total,
      ).toBe(1);
      expect((await service.listReviews(ownerA, { search: '.*' })).total).toBe(
        0,
      );
    });

    it('paginates', async () => {
      const res = await service.listReviews(ownerA, { page: 2, limit: 1 });
      expect(res).toMatchObject({ total: 2, page: 2, limit: 1, totalPages: 2 });
      expect(res.data).toHaveLength(1);
    });

    it('rejects a missing or malformed actor id', async () => {
      await expect(service.listReviews(undefined, {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.listReviews('not-an-id', {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('updateReview', () => {
    it('pins and unpins a review of an owned restaurant', async () => {
      const at = '2026-12-10T10:00:00.000Z';
      const pinned = await service.updateReview(ownerA, String(reviewA1._id), {
        pinnedAt: at,
      });
      expect(pinned.pinnedAt).toEqual(new Date(at));
      const unpinned = await service.updateReview(
        ownerA,
        String(reviewA1._id),
        { pinnedAt: null },
      );
      expect(unpinned.pinnedAt).toBeNull();
    });

    it('features and unfeatures a review of an owned restaurant', async () => {
      expect(
        (
          await service.updateReview(ownerA, String(reviewA1._id), {
            isFeatured: true,
          })
        ).isFeatured,
      ).toBe(true);
      expect(
        (
          await service.updateReview(ownerA, String(reviewA1._id), {
            isFeatured: false,
          })
        ).isFeatured,
      ).toBe(false);
    });

    it('writes only isFeatured/pinnedAt, scoped to the review and its restaurant', async () => {
      await service.updateReview(ownerA, String(reviewA1._id), {
        isFeatured: true,
        status: 'hidden',
        noiDung: 'sửa nội dung',
      } as any);
      const [filter, update] = reviews.calls.findOneAndUpdate[0];
      expect(Object.keys(update.$set)).toEqual(['isFeatured']);
      expect(String(filter._id)).toBe(String(reviewA1._id));
      expect(String(filter.restaurantId)).toBe(String(rA1._id));
      const stored = reviews.store.get(String(reviewA1._id));
      expect(stored.status).toBe('active');
      expect(stored.noiDung).toBe('Ngon lắm');
    });

    it('rejects a review of another owner restaurant (403) without writing', async () => {
      await expect(
        service.updateReview(ownerA, String(reviewB._id), { isFeatured: true }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(reviews.calls.findOneAndUpdate).toHaveLength(0);
      expect(reviews.store.get(String(reviewB._id)).isFeatured).toBe(false);
    });

    it('rejects a review whose restaurant no longer exists (403)', async () => {
      const orphan = reviews.insert({
        restaurantId: new Types.ObjectId(),
        noiDung: 'x',
        isFeatured: false,
      });
      await expect(
        service.updateReview(ownerA, String(orphan._id), { isFeatured: true }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns 404 for an unknown or malformed review id', async () => {
      await expect(
        service.updateReview(ownerA, String(new Types.ObjectId()), {
          isFeatured: true,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.updateReview(ownerA, 'abc', { isFeatured: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects an empty update (400)', async () => {
      await expect(
        service.updateReview(ownerA, String(reviewA1._id), {}),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

const JWT_SECRET = 'owner-reviews-http-spec-secret-not-a-real-key';

/** Drives the Express instance in-process (no listening socket). */
function dispatchHttp(
  expressApp: any,
  method: string,
  url: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1' };
  if (options.token) req.headers.authorization = `Bearer ${options.token}`;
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
      if (chunk) chunks.push(Buffer.from(chunk));
      return origWrite(chunk, ...rest);
    }) as any;
    res.end = ((chunk?: any, ...rest: any[]) => {
      if (chunk) chunks.push(Buffer.from(chunk));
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

describe('[HTTP] /admin/owner/reviews (real JwtStrategy, RolesGuard, ValidationPipe)', () => {
  let app: INestApplication;
  let http: any;
  const users = new Map<string, any>();
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};
  const reviews = createInMemoryModel();
  const restaurants = createInMemoryModel();
  const legacyReviewsService = {
    getAllReviews: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    updateReview: jest.fn().mockResolvedValue({ updated: true }),
    deleteReview: jest.fn().mockResolvedValue({ deleted: true }),
    reviewModel: {
      findById: (id: string) => ({
        exec: async () => reviews.store.get(String(id)) || null,
      }),
    },
  };
  let reviewA: any;
  let reviewB: any;
  let rA: any;
  let rB: any;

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
    // Since granular RBAC (#54) moderating someone else's review needs the
    // reviews.moderate permission (super_admin has every permission); admins get
    // no permission by default.
    for (const [key, role, permissions] of [
      ['super', 'super_admin', []],
      ['admin', 'admin', ['reviews.moderate']],
      ['adminNoModerate', 'admin', ['reviews.read']],
      ['ownerA', 'owner', []],
      ['ownerB', 'owner', []],
      ['user', 'user', []],
    ] as const) {
      const _id = new Types.ObjectId();
      users.set(String(_id), {
        _id,
        email: `${key}@local.gastrowise.test`,
        role,
        permissions: [...permissions],
        status: 'active',
      });
      ids[key] = String(_id);
    }
    const usersService = {
      findOne: async (id: string) => {
        const user = users.get(String(id));
        if (!user) throw new NotFoundException();
        return user;
      },
    };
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
      controllers: [OwnerReviewsController, ReviewsController],
      providers: [
        JwtStrategy,
        OwnerReviewsService,
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET }) },
        { provide: UsersService, useValue: usersService },
        { provide: ReviewsService, useValue: legacyReviewsService },
        { provide: getModelToken(Review.name), useValue: reviews },
        { provide: getModelToken(Restaurant.name), useValue: restaurants },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Same global pipe and prefix as apps/core-service/src/main.ts.
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.setGlobalPrefix('api/v1');
    await app.init();
    http = app.getHttpAdapter().getInstance();
    const jwt = app.get(JwtService);
    for (const key of Object.keys(ids)) {
      const user = users.get(ids[key]);
      tokens[key] = await jwt.signAsync({
        sub: ids[key],
        email: user.email,
        role: user.role,
      });
    }
    rA = restaurants.insert({
      tenQuan: 'Quán A',
      ownerId: new Types.ObjectId(ids.ownerA),
    });
    rB = restaurants.insert({
      tenQuan: 'Quán B',
      ownerId: new Types.ObjectId(ids.ownerB),
    });
    reviewA = reviews.insert({
      restaurantId: rA._id,
      userId: new Types.ObjectId(ids.user),
      noiDung: 'A',
      status: 'active',
      isFeatured: false,
      pinnedAt: null,
    });
    reviewB = reviews.insert({
      restaurantId: rB._id,
      noiDung: 'B',
      status: 'active',
      isFeatured: false,
      pinnedAt: null,
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    for (const id of [reviewA, reviewB].map((r) => String(r._id))) {
      Object.assign(reviews.store.get(id), {
        status: 'active',
        isFeatured: false,
        pinnedAt: null,
      });
    }
  });

  const base = '/api/v1/admin/owner/reviews';

  it('owner lists reviews of own restaurants only', async () => {
    const res = await call('ownerA', 'GET', base);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(String(res.body.data[0]._id)).toBe(String(reviewA._id));
  });

  it('a client-supplied ownerId is ignored (ownership comes from the token)', async () => {
    const res = await call('ownerA', 'GET', `${base}?ownerId=${ids.ownerB}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: any) => String(r._id))).toEqual([
      String(reviewA._id),
    ]);
  });

  it('owner cannot list reviews of another owner restaurant', async () => {
    const res = await call('ownerA', 'GET', `${base}?restaurantId=${rB._id}`);
    expect(res.status).toBe(403);
  });

  it('validates the query', async () => {
    expect((await call('ownerA', 'GET', `${base}?limit=101`)).status).toBe(400);
    expect((await call('ownerA', 'GET', `${base}?status=deleted`)).status).toBe(
      400,
    );
    expect(
      (await call('ownerA', 'GET', `${base}?restaurantId=abc`)).status,
    ).toBe(400);
  });

  it('owner pins/unpins and features/unfeatures own review', async () => {
    const at = '2026-12-10T10:00:00.000Z';
    let res = await call('ownerA', 'PATCH', `${base}/${reviewA._id}`, {
      pinnedAt: at,
      isFeatured: true,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ isFeatured: true, pinnedAt: at });
    res = await call('ownerA', 'PATCH', `${base}/${reviewA._id}`, {
      pinnedAt: null,
      isFeatured: false,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ isFeatured: false, pinnedAt: null });
  });

  it.each([
    [{ status: 'hidden' }],
    [{ isFeatured: true, status: 'hidden' }],
    [{ noiDung: 'sửa' }],
    [{ diemReview: 1 }],
    [{ restaurantId: '000000000000000000000000' }],
    [{ ownerId: '000000000000000000000000' }],
  ])(
    'owner cannot send other fields: %j -> 400, nothing written',
    async (body) => {
      const res = await call('ownerA', 'PATCH', `${base}/${reviewA._id}`, body);
      expect(res.status).toBe(400);
      expect(reviews.store.get(String(reviewA._id))).toMatchObject({
        status: 'active',
        isFeatured: false,
        noiDung: 'A',
      });
    },
  );

  it('rejects wrong types and an empty body', async () => {
    expect(
      (
        await call('ownerA', 'PATCH', `${base}/${reviewA._id}`, {
          isFeatured: 'true',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('ownerA', 'PATCH', `${base}/${reviewA._id}`, {
          pinnedAt: 'yesterday',
        })
      ).status,
    ).toBe(400);
    expect(
      (await call('ownerA', 'PATCH', `${base}/${reviewA._id}`, {})).status,
    ).toBe(400);
  });

  it('owner cannot update a review of another owner restaurant (403)', async () => {
    const res = await call('ownerA', 'PATCH', `${base}/${reviewB._id}`, {
      isFeatured: true,
    });
    expect(res.status).toBe(403);
    expect(reviews.store.get(String(reviewB._id)).isFeatured).toBe(false);
  });

  it('unknown review -> 404', async () => {
    const res = await call(
      'ownerA',
      'PATCH',
      `${base}/${new Types.ObjectId()}`,
      { isFeatured: true },
    );
    expect(res.status).toBe(404);
  });

  it('owner still cannot hide or delete reviews through the existing /reviews API', async () => {
    const patch = await call(
      'ownerA',
      'PATCH',
      `/api/v1/reviews/${reviewA._id}`,
      { status: 'hidden' },
    );
    expect(patch.status).toBe(403);
    const del = await call(
      'ownerA',
      'DELETE',
      `/api/v1/reviews/${reviewA._id}`,
    );
    expect(del.status).toBe(403);
    expect(legacyReviewsService.updateReview).not.toHaveBeenCalled();
    expect(legacyReviewsService.deleteReview).not.toHaveBeenCalled();
  });

  it.each(['super', 'admin', 'user'])(
    '%s gets 403 on the owner endpoints',
    async (who) => {
      expect((await call(who, 'GET', base)).status).toBe(403);
      expect(
        (
          await call(who, 'PATCH', `${base}/${reviewA._id}`, {
            isFeatured: true,
          })
        ).status,
      ).toBe(403);
    },
  );

  it('anonymous -> 401', async () => {
    expect((await call(undefined, 'GET', base)).status).toBe(401);
    expect(
      (
        await call(undefined, 'PATCH', `${base}/${reviewA._id}`, {
          isFeatured: true,
        })
      ).status,
    ).toBe(401);
  });

  it.each(['super', 'admin'])(
    '%s keeps using the existing review moderation API',
    async (who) => {
      const patch = await call(who, 'PATCH', `/api/v1/reviews/${reviewA._id}`, {
        status: 'hidden',
      });
      expect(patch.status).toBe(200);
      expect(legacyReviewsService.updateReview).toHaveBeenCalledWith(
        String(reviewA._id),
        expect.objectContaining({ status: 'hidden' }),
      );
      const del = await call(who, 'DELETE', `/api/v1/reviews/${reviewA._id}`);
      expect(del.status).toBe(200);
      expect((await call(who, 'GET', '/api/v1/reviews/all')).status).toBe(200);
    },
  );

  it('admin without reviews.moderate cannot hide or delete a review through /reviews', async () => {
    const patch = await call(
      'adminNoModerate',
      'PATCH',
      `/api/v1/reviews/${reviewA._id}`,
      { status: 'hidden' },
    );
    expect(patch.status).toBe(403);
    const del = await call(
      'adminNoModerate',
      'DELETE',
      `/api/v1/reviews/${reviewA._id}`,
    );
    expect(del.status).toBe(403);
    expect(legacyReviewsService.updateReview).not.toHaveBeenCalled();
    expect(legacyReviewsService.deleteReview).not.toHaveBeenCalled();
    expect(reviews.store.get(String(reviewA._id)).status).toBe('active');
  });
});
