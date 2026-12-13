import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AUTH_RATE_LIMIT_KEY } from '../auth/guards/auth-rate-limit.guard';
import { applyCoreBodyLimits } from '../http-body-limit';
import { NUTRITION_AI_CONFIG } from './nutrition-ai.config';
import { NutritionController } from './nutrition.controller';
import { NutritionModule } from './nutrition.module';
import {
  NUTRITION_PORTION_RATE_LIMIT,
  NUTRITION_READ_RATE_LIMIT,
} from './nutrition-request.guards';

/**
 * [Q161] Nutrition limits (60 GET / 30 POST per minute, per client and route)
 * behind the Render proxy chain. The supertest TCP peer (127.0.0.1) stands in
 * for Render's local proxy. The AI app is left unconfigured, so allowed
 * requests answer 503: the limiter counts them before the handler runs.
 */

const API = '/api/v1/nutrition';
const CLIENT = '203.0.113.7';
const OTHER_CLIENT = '192.0.2.44';
const RENDER_TAIL = '172.71.124.44, 10.26.252.59';
const viaRender = (client: string, spoof?: string) =>
  `${spoof ? `${spoof}, ` : ''}${client}, ${RENDER_TAIL}`;
const PORTION = { unit: 'size', size: 'M' };

async function createApp(trustProxy: string): Promise<NestExpressApplication> {
  const saved = {
    CORE_TRUST_PROXY: process.env.CORE_TRUST_PROXY,
    RENDER: process.env.RENDER,
  };
  process.env.CORE_TRUST_PROXY = trustProxy;
  delete process.env.RENDER;
  try {
    const moduleRef = await Test.createTestingModule({
      imports: [NutritionModule],
    })
      .overrideProvider(NUTRITION_AI_CONFIG)
      .useValue({ ok: false, reason: 'not configured in this test' })
      .compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    // Same global setup as apps/core-service/src/main.ts.
    applyCoreBodyLimits(app);
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.init();
    return app;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('[Q161][HTTP] nutrition limits behind the Render chain', () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());
  const get = (path: string, forwardedFor: string) =>
    http().get(`${API}${path}`).set('X-Forwarded-For', forwardedFor);
  const portion = (forwardedFor: string) =>
    http()
      .post(`${API}/dishes/pho_bo/portion`)
      .set('X-Forwarded-For', forwardedFor)
      .send(PORTION);

  afterEach(async () => {
    await app?.close();
  });

  it('limits are unchanged: 60 GET and 30 POST per minute', () => {
    expect(NUTRITION_READ_RATE_LIMIT).toEqual({ limit: 60, windowMs: 60_000 });
    expect(NUTRITION_PORTION_RATE_LIMIT).toEqual({
      limit: 30,
      windowMs: 60_000,
    });
    const limitOf = (method: keyof NutritionController): unknown =>
      Reflect.getMetadata(
        AUTH_RATE_LIMIT_KEY,
        NutritionController.prototype[method],
      );
    expect(limitOf('listDishes')).toBe(NUTRITION_READ_RATE_LIMIT);
    expect(limitOf('getDish')).toBe(NUTRITION_READ_RATE_LIMIT);
    expect(limitOf('getIngredient')).toBe(NUTRITION_READ_RATE_LIMIT);
    expect(limitOf('getPortion')).toBe(NUTRITION_PORTION_RATE_LIMIT);
  });

  describe('render mode', () => {
    beforeEach(async () => {
      app = await createApp('render');
    });

    it('GET: 60 per client even with a rotating spoofed prefix, then 429; another client is unaffected', async () => {
      for (let i = 0; i < 60; i += 1) {
        await get('/dishes', viaRender(CLIENT, `198.51.100.${i + 1}`)).expect(
          503,
        );
      }
      const res = await get(
        '/dishes',
        viaRender(CLIENT, '198.51.100.250'),
      ).expect(429);
      expect(res.headers['retry-after']).toMatch(/^\d+$/);
      expect(String((res.body as { message?: unknown }).message)).toContain(
        'dinh dưỡng',
      );
      await get('/dishes', viaRender(OTHER_CLIENT)).expect(503);
      // Buckets stay per route.
      await get('/dishes/pho_bo', viaRender(CLIENT)).expect(503);
      await get('/ingredients/onion_raw', viaRender(CLIENT)).expect(503);
    });

    it('POST portion: 30 per client even with a rotating spoofed prefix, then 429; another client is unaffected', async () => {
      for (let i = 0; i < 30; i += 1) {
        await portion(viaRender(CLIENT, `198.51.100.${i + 1}`)).expect(503);
      }
      await portion(viaRender(CLIENT, '198.51.100.250')).expect(429);
      await portion(viaRender(OTHER_CLIENT)).expect(503);
    });
  });

  it('mode none: X-Forwarded-For is ignored, all requests share the TCP peer bucket', async () => {
    app = await createApp('none');
    for (let i = 0; i < 30; i += 1) {
      await portion(viaRender(`192.0.2.${i + 1}`)).expect(503);
    }
    await portion(viaRender(OTHER_CLIENT)).expect(429);
  });
});
