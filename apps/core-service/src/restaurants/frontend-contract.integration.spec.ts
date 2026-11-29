import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { HttpService } from '@nestjs/axios';
import { of, throwError } from 'rxjs';
import { Types } from 'mongoose';
import { RestaurantsController } from './restaurants.controller';
import { DishesController } from './dishes.controller';
import { RecommendationsController } from './recommendations.controller';
import { RestaurantsService } from './restaurants.service';
import { Restaurant } from './schemas/restaurant.schema';
import { MenuItem } from './schemas/menu-item.schema';

async function dispatchHttp(
  expressApp: any,
  method: string,
  url: string,
): Promise<{ status: number; body: any; text: string }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method.toUpperCase();
  req.url = url;
  req.headers = { host: '127.0.0.1' };

  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  return new Promise((resolve, reject) => {
    res.write = ((chunk: any, ...rest: any[]) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return origWrite(chunk, ...rest);
    }) as any;
    res.end = ((chunk?: any, ...rest: any[]) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const out = origEnd(chunk, ...rest);
      const raw = Buffer.concat(chunks).toString('utf8');
      const sepIdx = raw.indexOf('\r\n\r\n');
      const text = sepIdx >= 0 && raw.startsWith('HTTP/') ? raw.slice(sepIdx + 4) : raw;
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      socket.destroy();
      resolve({ status: res.statusCode, body: parsed, text });
      return out;
    }) as any;
    res.on('error', reject);
    expressApp(req, res);
    req.push(null);
  });
}

function makeCursor<T>(result: T) {
  const c: any = {};
  c.select = jest.fn(() => c);
  c.populate = jest.fn(() => c);
  c.sort = jest.fn(() => c);
  c.skip = jest.fn(() => c);
  c.limit = jest.fn(() => c);
  c.lean = jest.fn(() => c);
  c.exec = jest.fn().mockResolvedValue(result);
  return c;
}

describe('M11.2 Frontend Discovery & Recommendation HTTP Contract Integration (Flows A–C)', () => {
  let app: INestApplication;
  let expressApp: any;
  let mockHttpService: { post: jest.Mock };
  const originalEnv = { ...process.env };

  const restId = new Types.ObjectId().toHexString();
  const dishId = new Types.ObjectId().toHexString();

  const sampleRestaurant = {
    _id: new Types.ObjectId(restId),
    tenQuan: 'Phở Hòa Pasteur',
    diaChi: '260C Pasteur, Phường Võ Thị Sáu, Quận 3, TP. HCM',
    cityId: 'hcmc',
    diemTrungBinh: 4.5,
    ratingScale: '5_point',
    giaCa: '65.000đ - 95.000đ',
    tags: 'Phở, Món Việt',
    lat: 10.7852,
    lon: 106.6879,
    location: { type: 'Point', coordinates: [106.6879, 10.7852] },
    status: 'open',
    isVerified: true,
    isFeatured: true,
    ingestionBatchId: 'secret-batch-id',
  };

  const sampleDish = {
    _id: new Types.ObjectId(dishId),
    restaurantId: new Types.ObjectId(restId),
    name: 'Phở Tái Nạm',
    description: 'Phở bò nước dùng xương',
    price: 75000,
    image: 'https://cdn.local.test/pho.jpg',
    isVegetarian: false,
    tags: ['Phở', 'Món chính'],
    isAvailable: true,
    isFeatured: true,
    externalSourceId: 'sf-secret-dish-id',
    sourceMetadata: { rawScraperToken: 'hidden' },
  };

  beforeAll(async () => {
    process.env.INTERNAL_AI_KEY = 'm11-2-test-ai-key-32characters!!';
    process.env.AI_SERVICE_URL = 'http://ai-service.local:5000';

    mockHttpService = { post: jest.fn() };

    const restaurantModel = {
      find: jest.fn(() => makeCursor([sampleRestaurant])),
      findById: jest.fn(() => makeCursor(sampleRestaurant)),
      findOne: jest.fn(() => makeCursor(sampleRestaurant)),
      countDocuments: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(1) })),
    };

    const menuItemModel = {
      find: jest.fn(() => makeCursor([sampleDish])),
      findById: jest.fn(() => makeCursor(sampleDish)),
      countDocuments: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(1) })),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [
        RestaurantsController,
        DishesController,
        RecommendationsController,
      ],
      providers: [
        RestaurantsService,
        { provide: getModelToken(Restaurant.name), useValue: restaurantModel },
        { provide: getModelToken(MenuItem.name), useValue: menuItemModel },
        { provide: HttpService, useValue: mockHttpService },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api/v1');
    await app.init();
    expressApp = app.getHttpAdapter().getInstance();
  });

  afterAll(async () => {
    if (app) await app.close();
    process.env = { ...originalEnv };
  });

  beforeEach(() => {
    mockHttpService.post.mockReset();
  });

  it('Flow A & B: serves paginated restaurants, dishes, and details without leaking internal ingestion fields', async () => {
    const restList = await dispatchHttp(
      expressApp,
      'GET',
      '/api/v1/restaurants?page=1&limit=10&city=hcmc',
    );
    expect(restList.status).toBe(200);
    expect(restList.body.meta).toEqual({
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    expect(restList.text).not.toContain('secret-batch-id');

    const dishList = await dispatchHttp(
      expressApp,
      'GET',
      '/api/v1/dishes?page=1&limit=10&sortBy=price&order=asc',
    );
    expect(dishList.status).toBe(200);
    expect(dishList.body.data).toHaveLength(1);
    expect(dishList.text).not.toContain('rawScraperToken');
    expect(dishList.text).not.toContain('sf-secret-dish-id');

    const dishDetail = await dispatchHttp(
      expressApp,
      'GET',
      `/api/v1/dishes/${dishId}`,
    );
    expect(dishDetail.status).toBe(200);
    expect(dishDetail.body.id).toBe(dishId);
    expect(dishDetail.body.restaurant).toBeUndefined();
  });

  it('Flow C: returns hybrid AI recommendation when AI responds 200, falls back deterministically when AI fails, and rejects invalid params with 400', async () => {
    // 1. AI available -> hybrid strategy
    mockHttpService.post.mockReturnValueOnce(
      of({
        data: {
          scores: [{ id: restId, score: 0.92 }],
        },
      }),
    );
    const hybridRes = await dispatchHttp(
      expressApp,
      'GET',
      '/api/v1/recommendations/food?keyword=Ph%E1%BB%9F&latitude=10.785&longitude=106.688&radiusKm=5&maxBudget=100000',
    );
    expect(hybridRes.status).toBe(200);
    expect(hybridRes.body.meta.strategy).toBe('hybrid');
    expect(hybridRes.body.data).toHaveLength(1);

    // 2. AI unavailable (timeout / ECONNREFUSED) -> deterministic fallback
    mockHttpService.post.mockReturnValueOnce(
      throwError(() => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })),
    );
    const fallbackRes = await dispatchHttp(
      expressApp,
      'GET',
      '/api/v1/recommendations/food?keyword=Ph%E1%BB%9F&latitude=10.785&longitude=106.688&radiusKm=5&maxBudget=100000',
    );
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.meta.strategy).toBe('deterministic');
    expect(fallbackRes.body.data).toHaveLength(1);
    expect(fallbackRes.body.data[0].recommendedDishes[0].price).toBeLessThanOrEqual(100000);

    // 3. Invalid parameters -> HTTP 400
    const badCoord = await dispatchHttp(
      expressApp,
      'GET',
      '/api/v1/recommendations/food?latitude=0&longitude=0',
    );
    expect(badCoord.status).toBe(400);

    const badBudget = await dispatchHttp(
      expressApp,
      'GET',
      '/api/v1/recommendations/food?minBudget=200000&maxBudget=50000',
    );
    expect(badBudget.status).toBe(400);
  });
});
