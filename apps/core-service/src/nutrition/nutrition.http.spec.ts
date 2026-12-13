import { createServer, IncomingHttpHeaders, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { applyCoreBodyLimits } from '../http-body-limit';
import { NUTRITION_AI_CONFIG } from './nutrition-ai.config';
import type { NutritionAiConfigResult } from './nutrition-ai.config';
import { NutritionModule } from './nutrition.module';
import {
  NUTRITION_MAX_BODY_BYTES,
  NUTRITION_PORTION_RATE_LIMIT,
  NUTRITION_READ_RATE_LIMIT,
} from './nutrition-request.guards';

const KEY = 'nutrition-key-for-http-spec-only-0123456789';
const API = '/api/v1/nutrition';

// ------------------------------------------------------------------ fixtures
// Shapes of the AI N2b responses on the real dataset (docs/ai/NUTRITION_N2B_API.md).

const PROVENANCE_BLOCKER =
  'recipe provenance: source team_weighed_recipes (team recipe grams) has no verified origin and license yet (Q151/Q156)';

const DISH_LIST = {
  dishes: [
    {
      dish_key: 'pho_bo',
      model_class: 'Pho',
      name_vi: 'Phở bò',
      name_en: 'Beef pho',
      data_quality: 'reference_proxy',
      official: false,
      blockers: ['team recipe not weighed', PROVENANCE_BLOCKER],
    },
    {
      dish_key: 'bot_chien',
      model_class: null,
      name_vi: 'Bột chiên',
      name_en: 'Fried rice flour cake',
      data_quality: 'no_data',
      official: false,
      blockers: ['team recipe not weighed', PROVENANCE_BLOCKER],
    },
  ],
  recipe_provenance_blockers: [PROVENANCE_BLOCKER],
};

function dishResponse(includeReferences: boolean) {
  return {
    nutrition: {
      dish_key: 'pho_bo',
      found: true,
      data_quality: 'reference_proxy',
      blockers: ['team recipe not weighed', PROVENANCE_BLOCKER],
      per_100g: null,
      recipe_grams: null,
      serving_grams: null,
      per_serving: null,
      contributions: [],
      match_notes: { banh_pho_cooked: 'note' },
      references: [
        {
          source: { source_id: 'usda_fdc_fndds_2021_2023', food_id: '2707124' },
          match_quality: 'proxy',
          match_note: "FNDDS 'Soup, pho, with meat'",
          per_100g: includeReferences
            ? { energy_kcal: 77.0, protein_g: 5.81, carbs_g: 5.6, fat_g: 3.33 }
            : null,
          portions: includeReferences ? { '1 cup': 245.0 } : {},
        },
      ],
      recipe: {
        status: 'pending_weighing',
        measured_by: null,
        measured_on: null,
      },
      assumptions: [],
    },
    official: false,
    reference_values_included: includeReferences,
    reference_notice: includeReferences
      ? 'Reference data only, not official nutrition for this dish.'
      : null,
  };
}

function portionResponse(body: Record<string, unknown>) {
  return {
    dish_key: 'pho_bo',
    data_quality: 'reference_proxy',
    official: false,
    portion: {
      ...body,
      grams: null,
      nutrients: null,
      reason: 'dish is reference_proxy: no official numbers',
    },
    blockers: ['team recipe not weighed', PROVENANCE_BLOCKER],
  };
}

const INGREDIENT_PROXY = {
  official: false,
  ingredient: {
    ingredient_id: 'cooking_oil',
    found: true,
    match_quality: 'proxy',
    source: { food_id: '171411' },
    per_100g: {
      energy_kcal: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
    },
    eligible_for_recipe: false,
    blockers: [
      'ingredient cooking_oil: proxy match (a different food), not eligible for recipe_derived',
    ],
  },
};

const INGREDIENT_EXACT = {
  official: true,
  ingredient: {
    ingredient_id: 'onion_raw',
    found: true,
    match_quality: 'exact',
    match_note: null,
    per_100g: { energy_kcal: 40.0, protein_g: 1.1, carbs_g: 9.34, fat_g: 0.1 },
    eligible_for_recipe: true,
    blockers: [],
  },
};

// ------------------------------------------------------------- stub AI app

interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Reply {
  status: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

/** A local stand-in for the AI nutrition app (`nutrition_main.py`). */
class StubAi {
  readonly requests: Recorded[] = [];
  override?: Reply;
  private server!: Server;
  private readonly timers = new Set<NodeJS.Timeout>();
  url = '';

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const parsed = new URL(req.url ?? '/', 'http://stub');
        const recorded: Recorded = {
          method: req.method ?? '',
          path: parsed.pathname,
          query: parsed.searchParams,
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        this.requests.push(recorded);
        const reply = this.override ?? this.route(recorded);
        const send = () => {
          const payload =
            reply.text ??
            (reply.json === undefined ? '' : JSON.stringify(reply.json));
          res.writeHead(reply.status, {
            'content-type': reply.text ? 'text/html' : 'application/json',
            ...reply.headers,
          });
          res.end(payload);
        };
        if (reply.delayMs) {
          const timer = setTimeout(() => {
            this.timers.delete(timer);
            send();
          }, reply.delayMs);
          this.timers.add(timer);
        } else {
          send();
        }
      });
    });
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private route(r: Recorded): Reply {
    if (r.headers['x-internal-ai-key'] !== KEY) {
      return {
        status: 403,
        json: { detail: 'Invalid internal AI service key' },
      };
    }
    if (r.method === 'GET' && r.path === '/nutrition/dishes') {
      return { status: 200, json: DISH_LIST };
    }
    if (r.method === 'GET' && r.path === '/nutrition/dishes/pho_bo') {
      return {
        status: 200,
        json: dishResponse(r.query.get('include_reference_values') === 'true'),
      };
    }
    if (r.method === 'POST' && r.path === '/nutrition/dishes/pho_bo/portion') {
      return {
        status: 200,
        json: portionResponse(JSON.parse(r.body) as Record<string, unknown>),
      };
    }
    if (r.method === 'GET' && r.path === '/nutrition/ingredients/cooking_oil') {
      return { status: 200, json: INGREDIENT_PROXY };
    }
    if (r.method === 'GET' && r.path === '/nutrition/ingredients/onion_raw') {
      return { status: 200, json: INGREDIENT_EXACT };
    }
    const dish = /^\/nutrition\/dishes\/([a-z0-9_]+)(\/portion)?$/.exec(r.path);
    if (dish) {
      return {
        status: 404,
        json: { detail: `dish ${dish[1]}: not in dataset` },
      };
    }
    const ing = /^\/nutrition\/ingredients\/([a-z0-9_]+)$/.exec(r.path);
    if (ing) {
      return {
        status: 404,
        json: { detail: `ingredient ${ing[1]}: not in dataset` },
      };
    }
    return { status: 404, json: { detail: 'Not Found' } };
  }
}

// ------------------------------------------------------------------ the app

/** Reads a nested value of a JSON response body without `any` access. */
function at(value: unknown, ...path: Array<string | number>): unknown {
  return path.reduce<unknown>(
    (current, key) =>
      current !== null && typeof current === 'object'
        ? (current as Record<string | number, unknown>)[key]
        : undefined,
    value,
  );
}

async function createApp(
  configResult: NutritionAiConfigResult,
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [NutritionModule],
  })
    .overrideProvider(NUTRITION_AI_CONFIG)
    .useValue(configResult)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
  });
  // Same global setup as apps/core-service/src/main.ts.
  applyCoreBodyLimits(app);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  await app.init();
  return app;
}

function configFor(
  stub: { url: string },
  timeoutMs = 3000,
): NutritionAiConfigResult {
  return { ok: true, config: { baseUrl: stub.url, key: KEY, timeoutMs } };
}

describe('[HTTP] /api/v1/nutrition (N3a proxy, real axios to a stub AI app)', () => {
  let stub: StubAi;
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;

  beforeEach(async () => {
    stub = await new StubAi().start();
    app = await createApp(configFor(stub));
    http = request(app.getHttpServer());
  });

  afterEach(async () => {
    await app?.close();
    await stub?.stop();
  });

  function expectNoKeyLeak(res: request.Response) {
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(JSON.stringify(res.headers)).not.toContain(KEY);
  }

  describe('guest access and exact pass-through (Q155)', () => {
    it('GET /dishes: no JWT needed, body identical to the AI response', async () => {
      const res = await http.get(`${API}/dishes`).expect(200);
      expect(res.body).toEqual(DISH_LIST);
      expect(res.text).toBe(JSON.stringify(DISH_LIST));
      expectNoKeyLeak(res);
      expect(stub.requests).toHaveLength(1);
      expect(stub.requests[0].headers['x-internal-ai-key']).toBe(KEY);
    });

    it('GET /dishes/:key keeps nulls, official=false and blockers; no reference values by default', async () => {
      const res = await http.get(`${API}/dishes/pho_bo`).expect(200);
      expect(res.text).toBe(JSON.stringify(dishResponse(false)));
      expect(at(res.body, 'nutrition', 'per_100g')).toBeNull();
      expect(at(res.body, 'nutrition', 'per_serving')).toBeNull();
      expect(at(res.body, 'nutrition', 'references', 0, 'per_100g')).toBeNull();
      expect(at(res.body, 'reference_notice')).toBeNull();
      expect(res.text).not.toContain('"available"');
      expect(stub.requests[0].query.get('include_reference_values')).toBe(
        'false',
      );
    });

    it('include_reference_values=true is forwarded and the notice comes back unchanged', async () => {
      const res = await http
        .get(`${API}/dishes/pho_bo?include_reference_values=true`)
        .expect(200);
      expect(res.text).toBe(JSON.stringify(dishResponse(true)));
      expect(at(res.body, 'official')).toBe(false);
      expect(at(res.body, 'nutrition', 'data_quality')).toBe('reference_proxy');
      expect(stub.requests[0].query.get('include_reference_values')).toBe(
        'true',
      );
    });

    it('GET /ingredients/:id passes official numbers and proxy nulls unchanged', async () => {
      const exact = await http.get(`${API}/ingredients/onion_raw`).expect(200);
      expect(exact.text).toBe(JSON.stringify(INGREDIENT_EXACT));
      const proxy = await http
        .get(`${API}/ingredients/cooking_oil`)
        .expect(200);
      expect(proxy.text).toBe(JSON.stringify(INGREDIENT_PROXY));
      expect(
        at(proxy.body, 'ingredient', 'per_100g', 'energy_kcal'),
      ).toBeNull();
    });

    it.each([
      [{ unit: 'grams', amount: 350 }],
      [{ unit: 'size', size: 'M' }],
      [{ unit: 'size', size: 'S' }],
      [{ unit: 'count', amount: 2 }],
      [{ unit: 'grams', amount: 0.5 }],
      [{ unit: 'grams', amount: 5000 }],
      [{ unit: 'count', amount: 50 }],
    ])(
      'POST portion %j -> 200, AI receives exactly that body',
      async (body) => {
        const res = await http
          .post(`${API}/dishes/pho_bo/portion`)
          .send(body)
          .expect(200);
        expect(res.text).toBe(JSON.stringify(portionResponse(body)));
        expect(at(res.body, 'portion', 'nutrients')).toBeNull();
        expect(JSON.parse(stub.requests[0].body)).toEqual(body);
        expect(stub.requests[0].headers['content-type']).toContain(
          'application/json',
        );
      },
    );

    it('null amount/size are dropped, never sent as values', async () => {
      await http
        .post(`${API}/dishes/pho_bo/portion`)
        .send({ unit: 'size', size: 'M', amount: null })
        .expect(200);
      expect(JSON.parse(stub.requests[0].body)).toEqual({
        unit: 'size',
        size: 'M',
      });
    });
  });

  describe('client cannot override metadata, provenance or the internal key', () => {
    it.each([
      ['official', { official: true }],
      ['data_quality', { data_quality: 'recipe_derived' }],
      ['recipe grams', { recipe: [{ ingredient_id: 'beef', grams: 100 }] }],
      ['license flag', { license: 'CC0-1.0', usable_for_values: true }],
      ['verification', { verification: 'verified' }],
      ['provenance', { recipe_provenance_verified: true }],
      ['per_100g', { per_100g: { energy_kcal: 1 } }],
    ])(
      'POST portion with extra %s -> 400, nothing sent upstream',
      async (_l, extra) => {
        const res = await http
          .post(`${API}/dishes/pho_bo/portion`)
          .send({ unit: 'grams', amount: 350, ...extra })
          .expect(400);
        expectNoKeyLeak(res);
        expect(stub.requests).toHaveLength(0);
      },
    );

    it('unknown query parameters are not forwarded', async () => {
      await http
        .get(
          `${API}/dishes/pho_bo?official=true&data_quality=recipe_derived&license=CC0&include_reference_values=false`,
        )
        .expect(200);
      expect([...stub.requests[0].query.keys()]).toEqual([
        'include_reference_values',
      ]);
    });

    it('a client X-Internal-AI-Key or Authorization header is never forwarded', async () => {
      await http
        .get(`${API}/dishes`)
        .set('X-Internal-AI-Key', 'client-chosen-key')
        .set('Authorization', 'Bearer client-token')
        .set('Cookie', 'session=abc')
        .expect(200);
      const headers = stub.requests[0].headers;
      expect(headers['x-internal-ai-key']).toBe(KEY);
      expect(headers.authorization).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
    });
  });

  describe('input validation (400 before any upstream call)', () => {
    it.each([
      ['uppercase', 'PHO_BO'],
      ['dash', 'pho-bo'],
      ['dot', 'pho.bo'],
      ['encoded slash', 'pho%2Fbo'],
      ['encoded traversal', '..%2F..%2Fadmin'],
      ['65 chars', 'a'.repeat(65)],
      ['unicode', encodeURIComponent('phở')],
    ])('dish key %s -> 400', async (_l, key) => {
      await http.get(`${API}/dishes/${key}`).expect(400);
      await http
        .post(`${API}/dishes/${key}/portion`)
        .send({ unit: 'grams', amount: 1 })
        .expect(400);
      await http.get(`${API}/ingredients/${key}`).expect(400);
      expect(stub.requests).toHaveLength(0);
    });

    it.each(['1', 'yes', 'TRUE', '', 'true&include_reference_values=true'])(
      'include_reference_values=%p -> 400',
      async (value) => {
        await http
          .get(`${API}/dishes/pho_bo?include_reference_values=${value}`)
          .expect(400);
        expect(stub.requests).toHaveLength(0);
      },
    );

    it.each([
      ['empty body', {}],
      ['unknown unit', { unit: 'kg', amount: 1 }],
      ['grams without amount', { unit: 'grams' }],
      ['grams with size', { unit: 'grams', amount: 350, size: 'M' }],
      ['zero grams', { unit: 'grams', amount: 0 }],
      ['negative grams', { unit: 'grams', amount: -1 }],
      ['too many grams', { unit: 'grams', amount: 5000.01 }],
      ['amount as string', { unit: 'grams', amount: '350' }],
      ['amount as boolean', { unit: 'grams', amount: true }],
      ['size without size', { unit: 'size' }],
      ['size XL', { unit: 'size', size: 'XL' }],
      ['size lowercase', { unit: 'size', size: 'm' }],
      ['size with amount', { unit: 'size', size: 'M', amount: 1 }],
      ['fractional count', { unit: 'count', amount: 1.5 }],
      ['count too high', { unit: 'count', amount: 51 }],
      ['count with size', { unit: 'count', amount: 1, size: 'M' }],
      ['array body', [{ unit: 'grams', amount: 1 }]],
    ])('portion %s -> 400', async (_l, body) => {
      await http.post(`${API}/dishes/pho_bo/portion`).send(body).expect(400);
      expect(stub.requests).toHaveLength(0);
    });

    it.each([
      ['NaN', '{"unit":"grams","amount":NaN}'],
      ['Infinity', '{"unit":"grams","amount":Infinity}'],
      ['broken JSON', '{"unit":"grams",'],
    ])('portion body with %s -> 400 (never 500)', async (_l, raw) => {
      await http
        .post(`${API}/dishes/pho_bo/portion`)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(400);
      expect(stub.requests).toHaveLength(0);
    });

    it('a non-JSON body carries no unit -> 400', async () => {
      await http
        .post(`${API}/dishes/pho_bo/portion`)
        .set('Content-Type', 'text/plain')
        .send('unit=grams&amount=1')
        .expect(400);
      expect(stub.requests).toHaveLength(0);
    });

    it(`portion body above ${NUTRITION_MAX_BODY_BYTES} bytes -> 413`, async () => {
      await http
        .post(`${API}/dishes/pho_bo/portion`)
        .send({
          unit: 'grams',
          amount: 1,
          pad: 'x'.repeat(NUTRITION_MAX_BODY_BYTES),
        })
        .expect(413);
      expect(stub.requests).toHaveLength(0);
    });
  });

  describe('upstream errors', () => {
    it('unknown dish / ingredient -> 404', async () => {
      const dish = await http.get(`${API}/dishes/com_tam`).expect(404);
      expect(at(dish.body, 'message')).toBe(
        'Không tìm thấy món ăn trong dữ liệu dinh dưỡng',
      );
      await http
        .post(`${API}/dishes/com_tam/portion`)
        .send({ unit: 'size', size: 'M' })
        .expect(404);
      const ing = await http.get(`${API}/ingredients/unobtainium`).expect(404);
      expect(at(ing.body, 'message')).toBe(
        'Không tìm thấy nguyên liệu trong dữ liệu dinh dưỡng',
      );
    });

    it.each([
      [
        'wrong key (403)',
        { status: 403, json: { detail: 'Invalid internal AI service key' } },
      ],
      [
        'missing key (401)',
        { status: 401, json: { detail: 'Missing X-Internal-AI-Key header' } },
      ],
      [
        'AI 500',
        { status: 500, json: { detail: 'Internal configuration error' } },
      ],
      [
        'route missing (FastAPI 404)',
        { status: 404, json: { detail: 'Not Found' } },
      ],
      [
        'HTML instead of JSON',
        { status: 200, text: '<html>proxy error</html>' },
      ],
      ['JSON outside the contract', { status: 200, json: { ok: true } }],
    ])('%s -> 503 without upstream details', async (_l, reply: Reply) => {
      stub.override = reply;
      const res = await http.get(`${API}/dishes/pho_bo`).expect(503);
      expect(at(res.body, 'message')).toBe(
        'Dịch vụ dinh dưỡng tạm thời không khả dụng',
      );
      expect(res.text).not.toMatch(
        /Invalid internal|Missing X-Internal|127\.0\.0\.1|proxy error|Not Found/,
      );
      expectNoKeyLeak(res);
    });

    it('AI 422 -> 400', async () => {
      stub.override = {
        status: 422,
        json: { detail: [{ type: 'x', loc: ['body'], msg: 'bad' }] },
      };
      const res = await http
        .post(`${API}/dishes/pho_bo/portion`)
        .send({ unit: 'grams', amount: 1 })
        .expect(400);
      expect(at(res.body, 'message')).toBe(
        'Yêu cầu tra cứu dinh dưỡng không hợp lệ',
      );
    });

    it('a redirect is not followed, so the key never reaches another host', async () => {
      const elsewhere = await new StubAi().start();
      try {
        stub.override = {
          status: 302,
          headers: { location: `${elsewhere.url}/nutrition/dishes` },
        };
        await http.get(`${API}/dishes`).expect(503);
        expect(elsewhere.requests).toHaveLength(0);
      } finally {
        await elsewhere.stop();
      }
    });

    it('AI slower than the timeout -> 503', async () => {
      await app.close();
      app = await createApp(configFor(stub, 300));
      http = request(app.getHttpServer());
      stub.override = { status: 200, json: DISH_LIST, delayMs: 1500 };
      await http.get(`${API}/dishes`).expect(503);
    });

    it('AI not reachable -> 503', async () => {
      const gone = await new StubAi().start();
      await gone.stop();
      await app.close();
      app = await createApp(configFor(gone));
      http = request(app.getHttpServer());
      await http.get(`${API}/dishes`).expect(503);
    });
  });

  describe('not configured (no NUTRITION_* env)', () => {
    it('every route answers 503 and nothing is sent', async () => {
      await app.close();
      app = await createApp({
        ok: false,
        reason: 'NUTRITION_AI_SERVICE_URL is not set',
      });
      http = request(app.getHttpServer());
      await http.get(`${API}/dishes`).expect(503);
      await http.get(`${API}/dishes/pho_bo`).expect(503);
      await http
        .post(`${API}/dishes/pho_bo/portion`)
        .send({ unit: 'grams', amount: 1 })
        .expect(503);
      await http.get(`${API}/ingredients/onion_raw`).expect(503);
      expect(stub.requests).toHaveLength(0);
    });
  });

  describe('rate limit (existing Core limiter, per IP and route)', () => {
    it(`GET routes allow ${NUTRITION_READ_RATE_LIMIT.limit} requests per window, then 429 with Retry-After`, async () => {
      for (let i = 0; i < NUTRITION_READ_RATE_LIMIT.limit; i += 1) {
        await http.get(`${API}/dishes`).expect(200);
      }
      const res = await http.get(`${API}/dishes`).expect(429);
      expect(res.headers['retry-after']).toMatch(/^\d+$/);
      expect(at(res.body, 'message')).toContain('dinh dưỡng');
      expect(stub.requests).toHaveLength(NUTRITION_READ_RATE_LIMIT.limit);
      // Other routes have their own bucket.
      await http.get(`${API}/ingredients/onion_raw`).expect(200);
    });

    it(`POST portion allows ${NUTRITION_PORTION_RATE_LIMIT.limit} requests (invalid ones count too), then 429`, async () => {
      for (let i = 0; i < NUTRITION_PORTION_RATE_LIMIT.limit; i += 1) {
        await http
          .post(`${API}/dishes/pho_bo/portion`)
          .send(i % 2 ? { unit: 'size', size: 'M' } : { unit: 'kg' })
          .expect(i % 2 ? 200 : 400);
      }
      await http
        .post(`${API}/dishes/pho_bo/portion`)
        .send({ unit: 'size', size: 'M' })
        .expect(429);
    });
  });
});
