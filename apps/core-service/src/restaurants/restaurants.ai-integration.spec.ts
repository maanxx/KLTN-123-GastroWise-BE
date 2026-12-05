import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { HttpService } from '@nestjs/axios';
import {
  BadRequestException,
  INestApplication,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Observable, of, throwError } from 'rxjs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { RestaurantsService } from './restaurants.service';
import { RestaurantsController } from './restaurants.controller';
import { Restaurant } from './schemas/restaurant.schema';
import { MenuItem } from './schemas/menu-item.schema';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import {
  AI_TIMEOUT_MS,
  MAX_FOOD_IMAGE_BYTES,
  describeAiError,
  toAiClientException,
} from './ai-integration.util';

const TEST_AI_KEY = 'test-ai-key-for-ai-integration-spec';

/** Kết quả trả về của service, đọc theo kiểu lỏng để kiểm tra contract JSON. */
type ApiResult = {
  data: Array<Record<string, unknown>>;
  results?: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

interface AiCallConfig {
  timeout?: number;
  headers: Record<string, string>;
}

type AiPostMock = jest.Mock<
  Observable<unknown>,
  [string, Record<string, unknown>, AiCallConfig]
>;

const PUBLIC_ID = '673100000000000000000001';
const HIDDEN_ID = '673100000000000000000099';

const publicRestaurant = {
  _id: PUBLIC_ID,
  tenQuan: 'Phở Hòa Pasteur',
  name: 'Phở Hòa Pasteur',
  diaChi: '260C Pasteur, Q3, TP.HCM',
  diemTrungBinh: 4.7,
  lat: 10.789,
  lon: 106.69,
  status: 'open',
};

/** Lỗi giống axios: có response.status khi upstream trả HTTP, có code khi lỗi mạng. */
function upstreamError(status?: number, code?: string): Error {
  const err = new Error(
    status !== undefined
      ? `Request failed with status code ${status}`
      : `connect ${code}`,
  ) as Error & {
    response?: { status: number };
    code?: string;
    config?: { headers: Record<string, string> };
  };
  if (status !== undefined) err.response = { status };
  if (code) err.code = code;
  err.config = { headers: { 'X-Internal-AI-Key': TEST_AI_KEY } };
  return err;
}

function imageFile(
  overrides: Partial<Express.Multer.File> = {},
): Express.Multer.File {
  return {
    buffer: Buffer.from('fake-jpeg-bytes'),
    originalname: 'pho.jpg',
    mimetype: 'image/jpeg',
    ...overrides,
  } as Express.Multer.File;
}

describe('RestaurantsService - AI integration error contract', () => {
  let service: RestaurantsService;
  let mockHttpService: { post: AiPostMock };
  let findResult: Array<Record<string, unknown>>;
  let mockRestaurantModel: {
    find: jest.Mock<unknown, [unknown]>;
    countDocuments: jest.Mock;
    aggregate: jest.Mock;
  };

  beforeEach(async () => {
    process.env.INTERNAL_AI_KEY = TEST_AI_KEY;
    findResult = [publicRestaurant];

    const queryChain = {
      lean: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      exec: jest.fn().mockImplementation(() => Promise.resolve(findResult)),
    };
    mockRestaurantModel = {
      find: jest.fn<unknown, [unknown]>().mockReturnValue(queryChain),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
      aggregate: jest.fn().mockResolvedValue([]),
    };
    mockHttpService = { post: jest.fn() as AiPostMock };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RestaurantsService,
        {
          provide: getModelToken(Restaurant.name),
          useValue: mockRestaurantModel,
        },
        {
          provide: getModelToken(MenuItem.name),
          useValue: { find: jest.fn() },
        },
        { provide: HttpService, useValue: mockHttpService },
      ],
    }).compile();

    service = module.get(RestaurantsService);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  describe('searchByImage (Predict Food)', () => {
    it.each([
      ['no file', null],
      ['an empty buffer', imageFile({ buffer: Buffer.alloc(0) })],
    ])('rejects %s with 400 without calling AI', async (_label, file) => {
      await expect(
        service.searchByImage(file as unknown as Express.Multer.File),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockHttpService.post).not.toHaveBeenCalled();
    });

    it('rejects an unsupported MIME type with 400 without calling AI', async () => {
      await expect(
        service.searchByImage(imageFile({ mimetype: 'application/pdf' })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockHttpService.post).not.toHaveBeenCalled();
    });

    it.each([400, 413, 415, 422])(
      'maps AI %i (bad image data) to 400',
      async (status) => {
        mockHttpService.post.mockReturnValue(
          throwError(() => upstreamError(status)),
        );
        await expect(service.searchByImage(imageFile())).rejects.toBeInstanceOf(
          BadRequestException,
        );
      },
    );

    it.each([
      ['AI 500', upstreamError(500)],
      ['AI 401 (internal key misconfigured)', upstreamError(401)],
      ['AI 403 (internal key rejected)', upstreamError(403)],
      ['a timeout', upstreamError(undefined, 'ECONNABORTED')],
      ['a refused connection', upstreamError(undefined, 'ECONNREFUSED')],
    ])('maps %s to 503 instead of a 2xx error body', async (_label, err) => {
      mockHttpService.post.mockReturnValue(throwError(() => err));
      await expect(service.searchByImage(imageFile())).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('sends the internal key and the predict-food timeout to AI', async () => {
      mockHttpService.post.mockReturnValue(
        of({ data: { food_name: null, confidence: 0.2 } }),
      );
      await service.searchByImage(imageFile());

      const [url, , config] = mockHttpService.post.mock.calls[0];
      expect(url).toMatch(/\/predict-food$/);
      expect(config.timeout).toBe(AI_TIMEOUT_MS.predictFood);
      expect(config.headers['X-Internal-AI-Key']).toBe(TEST_AI_KEY);
    });

    it('returns an explicit not-recognised result (no fake dish) when AI finds nothing', async () => {
      mockHttpService.post.mockReturnValue(
        of({ data: { food_name: null, confidence: 0.21 } }),
      );
      const result: ApiResult = await service.searchByImage(imageFile());

      expect(result).toMatchObject({
        data: [],
        total: 0,
        detectedFood: null,
        confidence: 0.21,
        isConfident: false,
      });
      expect(result.message).toBeTruthy();
    });

    it('passes through confidence, isConfident and nutrition on success and keeps the legacy keys', async () => {
      const nutrition = { calories: 450, protein: 25 };
      mockHttpService.post.mockReturnValue(
        of({
          data: {
            food_name: 'Phở',
            confidence: 0.91,
            is_confident: true,
            nutrition,
          },
        }),
      );
      jest
        .spyOn(service, 'findAll')
        .mockResolvedValue({ data: [publicRestaurant] } as never);

      const result: ApiResult = await service.searchByImage(imageFile());

      expect(result.detectedFood).toBe('Phở');
      expect(result.confidence).toBe(0.91);
      expect(result.isConfident).toBe(true);
      expect(result.nutrition).toEqual(nutrition);
      expect(result.data).toHaveLength(1);
      for (const key of ['englishName', 'similarDishes', 'touristGuide']) {
        expect(result).toHaveProperty(key);
      }
    });

    it('reports a low-confidence AI result as not confident', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: { food_name: 'Phở', confidence: 0.42, is_confident: false },
        }),
      );
      jest.spyOn(service, 'findAll').mockResolvedValue({ data: [] } as never);

      const result: ApiResult = await service.searchByImage(imageFile());
      expect(result.isConfident).toBe(false);
      expect(result.nutrition).toBeNull();
    });
  });

  describe('getWeatherRecommendation (Weather)', () => {
    it.each([
      ['an out-of-range latitude', '123', '106.7'],
      ['a non-numeric longitude', '10.7', 'abc'],
      ['only lat', '10.7', undefined],
      ['only lon', undefined, '106.7'],
    ])('rejects %s with 400 without calling AI', async (_l, lat, lon) => {
      await expect(
        service.getWeatherRecommendation(lat, lon),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockHttpService.post).not.toHaveBeenCalled();
    });

    it('calls AI without GPS when no coordinates are given', async () => {
      mockHttpService.post.mockReturnValue(
        of({ data: { weather: { temperature: 27 }, scores: [] } }),
      );
      await service.getWeatherRecommendation();
      const [, payload, config] = mockHttpService.post.mock.calls[0];
      expect(payload).toEqual({});
      expect(config.timeout).toBe(AI_TIMEOUT_MS.weather);
    });

    it('sends valid coordinates as user_gps numbers', async () => {
      mockHttpService.post.mockReturnValue(
        of({ data: { weather: { temperature: 27 }, scores: [] } }),
      );
      await service.getWeatherRecommendation('10.7769', '106.7009');
      const [, payload] = mockHttpService.post.mock.calls[0];
      expect(payload.user_gps).toEqual([10.7769, 106.7009]);
    });

    it.each([
      ['AI 500', upstreamError(500)],
      ['a timeout', upstreamError(undefined, 'ECONNABORTED')],
    ])(
      'returns 503 on %s instead of fabricated weather with 200',
      async (_l, err) => {
        mockHttpService.post.mockReturnValue(throwError(() => err));
        await expect(service.getWeatherRecommendation()).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
      },
    );

    it('returns 503 when AI answers without a weather object', async () => {
      mockHttpService.post.mockReturnValue(of({ data: { scores: [] } }));
      await expect(service.getWeatherRecommendation()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('returns real AI weather and hydrates only publicly visible restaurants', async () => {
      const weather = { temperature: 27.4, condition_code: 3 };
      mockHttpService.post.mockReturnValue(
        of({
          data: {
            weather,
            scores: [{ id: HIDDEN_ID }, { id: PUBLIC_ID }],
          },
        }),
      );
      findResult = [publicRestaurant]; // the visibility filter drops HIDDEN_ID

      const result: ApiResult = await service.getWeatherRecommendation();

      expect(result.weather).toEqual(weather);
      expect(result.total).toBe(1);
      expect(result.data[0].id ?? result.data[0]._id).toBe(PUBLIC_ID);
      const filter: unknown = mockRestaurantModel.find.mock.calls[0][0];
      expect(JSON.stringify(filter)).toContain('status');
    });
  });

  describe('getPersonalizedRecommendations (Recommend)', () => {
    const hybridResponse = {
      data: {
        is_cold_start: false,
        items: [{ id: PUBLIC_ID, score: 0.9, taste_score: 0.8 }],
      },
    };

    it('still calls the hybrid engine, without weather fields, when weather context fails', async () => {
      mockHttpService.post.mockImplementation((url: string) =>
        url.includes('/weather-recommend')
          ? throwError(() => upstreamError(undefined, 'ECONNABORTED'))
          : of(hybridResponse),
      );

      const result: ApiResult = await service.getPersonalizedRecommendations(
        undefined,
        '10.7769',
        '106.7009',
      );

      const hybridCall = mockHttpService.post.mock.calls.find(([url]) =>
        String(url).includes('/recommend/hybrid'),
      );
      expect(hybridCall).toBeDefined();
      expect(hybridCall![1]).not.toHaveProperty('weather_type');
      expect(hybridCall![1]).not.toHaveProperty('temperature');
      expect(result.degraded).toBeUndefined();
      expect(result.data[0].aiScore).toBe(0.9);
    });

    it('uses the weather-context timeout for the auxiliary weather call', async () => {
      mockHttpService.post.mockImplementation((url: string) =>
        url.includes('/weather-recommend')
          ? of({ data: { weather: { weather_type: 'hot', temperature: 34 } } })
          : of(hybridResponse),
      );

      await service.getPersonalizedRecommendations(undefined, '10.77', '106.7');

      const weatherCall = mockHttpService.post.mock.calls.find(([url]) =>
        String(url).includes('/weather-recommend'),
      );
      expect(weatherCall![2].timeout).toBe(AI_TIMEOUT_MS.weatherContext);
      const hybridCall = mockHttpService.post.mock.calls.find(([url]) =>
        String(url).includes('/recommend/hybrid'),
      );
      expect(hybridCall![1]).toMatchObject({
        weather_type: 'hot',
        temperature: 34,
      });
    });

    it('falls back to a flagged nearby list without fabricated AI scores when the hybrid engine fails', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() => upstreamError(500)),
      );
      jest
        .spyOn(service, 'findNearby')
        .mockResolvedValue([{ ...publicRestaurant, id: PUBLIC_ID }] as never);

      const result: ApiResult = await service.getPersonalizedRecommendations(
        undefined,
        '10.7769',
        '106.7009',
      );

      expect(result).toMatchObject({
        success: true,
        degraded: true,
        fallbackSource: 'nearby',
        total: 1,
      });
      expect(result.data[0]).not.toHaveProperty('aiScore');
      expect(result.data[0]).not.toHaveProperty('tasteScore');
    });

    it('falls back to a flagged top-rated list when there is no location', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() => upstreamError(503)),
      );

      const result: ApiResult = await service.getPersonalizedRecommendations();

      expect(result.degraded).toBe(true);
      expect(result.fallbackSource).toBe('top_rated');
      expect(result.data[0]).not.toHaveProperty('aiScore');
      expect(result.data[0]).not.toHaveProperty('tasteScore');
    });
  });

  describe('chatWithAI (Copilot)', () => {
    it('drops AI results that are not publicly visible instead of returning the raw AI record', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: {
            reply: 'Đây là vài quán phở',
            intent: 'search_food',
            entities: {},
            action_card: null,
            results: [
              { id: HIDDEN_ID, name: 'Quán chờ duyệt', explanation: 'x' },
              { id: PUBLIC_ID, name: 'Phở Hòa', explanation: 'Ngon' },
            ],
          },
        }),
      );
      findResult = [publicRestaurant];

      const result: ApiResult = await service.chatWithAI('phở');

      expect(result.data).toHaveLength(1);
      expect(result.results).toHaveLength(1);
      expect(JSON.stringify(result.data)).not.toContain('Quán chờ duyệt');
      expect(result.data[0].explanation).toBe('Ngon');
      expect(result.degraded).toBeUndefined();
    });

    it('returns an empty list when none of the AI results are public', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: {
            reply: 'ok',
            intent: 'search_food',
            results: [{ id: HIDDEN_ID, name: 'Quán đã đóng' }],
          },
        }),
      );
      findResult = [];

      const result: ApiResult = await service.chatWithAI('phở');
      expect(result.data).toEqual([]);
    });

    it('marks the keyword-search fallback as degraded when the Copilot AI is unavailable', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() => upstreamError(undefined, 'ECONNABORTED')),
      );
      jest
        .spyOn(service, 'findAll')
        .mockResolvedValue({ data: [publicRestaurant] } as never);

      const result: ApiResult = await service.chatWithAI('phở');

      expect(result.degraded).toBe(true);
      expect(result.intent).toBe('search_food');
      expect(result.data).toHaveLength(1);
    });
  });
});

describe('ai-integration.util', () => {
  it('describeAiError never includes request headers or the internal key', () => {
    const description = describeAiError(upstreamError(500));
    expect(description).toContain('status=500');
    expect(description).not.toContain(TEST_AI_KEY);
  });

  it('toAiClientException keeps an HttpException raised earlier', () => {
    const original = new BadRequestException('x');
    expect(
      toAiClientException(original, { invalidInput: 'a', unavailable: 'b' }),
    ).toBe(original);
  });
});

describe('POST /restaurants/search-by-image (HTTP boundary)', () => {
  let app: INestApplication;
  const searchByImage = jest.fn<Promise<unknown>, [Express.Multer.File]>();

  beforeAll(async () => {
    const allow = { canActivate: () => true };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [RestaurantsController],
      providers: [{ provide: RestaurantsService, useValue: { searchByImage } }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .overrideGuard(OptionalJwtAuthGuard)
      .useValue(allow)
      .compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    searchByImage.mockReset();
    searchByImage.mockResolvedValue({ data: [], detectedFood: 'Phở' });
  });

  it('accepts a JPEG upload and forwards it to the service', async () => {
    const res = await request(app.getHttpServer() as App)
      .post('/restaurants/search-by-image')
      .attach('file', Buffer.from('jpeg-bytes'), {
        filename: 'pho.jpg',
        contentType: 'image/jpeg',
      });

    expect(res.status).toBe(201);
    expect(searchByImage).toHaveBeenCalledTimes(1);
    const forwarded = searchByImage.mock.calls[0][0];
    expect(forwarded.mimetype).toBe('image/jpeg');
  });

  it('rejects a non-image upload with 400 before reaching the service', async () => {
    const res = await request(app.getHttpServer() as App)
      .post('/restaurants/search-by-image')
      .attach('file', Buffer.from('%PDF-1.4'), {
        filename: 'menu.pdf',
        contentType: 'application/pdf',
      });

    expect(res.status).toBe(400);
    expect(searchByImage).not.toHaveBeenCalled();
  });

  it('rejects an image larger than the limit with 413 before reaching the service', async () => {
    const res = await request(app.getHttpServer() as App)
      .post('/restaurants/search-by-image')
      .attach('file', Buffer.alloc(MAX_FOOD_IMAGE_BYTES + 1), {
        filename: 'big.jpg',
        contentType: 'image/jpeg',
      });

    expect(res.status).toBe(413);
    expect(searchByImage).not.toHaveBeenCalled();
  });
});
