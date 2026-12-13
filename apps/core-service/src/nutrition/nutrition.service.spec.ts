import { HttpService } from '@nestjs/axios';
import {
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AxiosRequestConfig } from 'axios';
import { Observable, of, throwError } from 'rxjs';
import { NUTRITION_AI_CONFIG } from './nutrition-ai.config';
import type { NutritionAiConfigResult } from './nutrition-ai.config';
import {
  NUTRITION_AI_MAX_RESPONSE_BYTES,
  NUTRITION_DISH_NOT_FOUND_MESSAGE,
  NUTRITION_INGREDIENT_NOT_FOUND_MESSAGE,
  NUTRITION_INVALID_INPUT_MESSAGE,
  NUTRITION_UNAVAILABLE_MESSAGE,
  NutritionService,
} from './nutrition.service';

const KEY = 'nutrition-key-for-service-spec-only';
const CONFIGURED: NutritionAiConfigResult = {
  ok: true,
  config: { baseUrl: 'http://ai.test:5001', key: KEY, timeoutMs: 4321 },
};

/** Shapes of the AI N2b responses with the nulls the real dataset returns. */
function dishPayload() {
  return {
    nutrition: {
      dish_key: 'pho_bo',
      found: true,
      data_quality: 'reference_proxy',
      blockers: ['team recipe not weighed'],
      per_100g: null,
      recipe_grams: null,
      serving_grams: null,
      per_serving: null,
      contributions: [],
      references: [
        {
          match_quality: 'proxy',
          per_100g: { energy_kcal: null, protein_g: null },
          portions: {},
        },
      ],
    },
    official: false,
    reference_values_included: false,
    reference_notice: null,
  };
}

function upstreamError(status?: number, data?: unknown, code?: string) {
  return Object.assign(
    new Error(status ? `Request failed with status code ${status}` : 'boom'),
    {
      isAxiosError: true,
      code,
      response: status === undefined ? undefined : { status, data },
    },
  );
}

async function createService(configResult = CONFIGURED) {
  const http = {
    request: jest.fn<Observable<unknown>, [AxiosRequestConfig]>(),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      NutritionService,
      { provide: HttpService, useValue: http },
      { provide: NUTRITION_AI_CONFIG, useValue: configResult },
    ],
  }).compile();
  return { service: moduleRef.get(NutritionService), http };
}

describe('NutritionService (N3a proxy)', () => {
  let logSpies: jest.SpyInstance[];

  beforeEach(() => {
    logSpies = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {}),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    for (const spy of logSpies) {
      for (const call of spy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain(KEY);
      }
    }
    jest.restoreAllMocks();
  });

  describe('request to the AI nutrition app', () => {
    it('GET dish: URL, internal key header, timeout, no redirects, response cap', async () => {
      const { service, http } = await createService();
      http.request.mockReturnValue(of({ status: 200, data: dishPayload() }));

      await service.getDish('pho_bo', true);

      expect(http.request).toHaveBeenCalledTimes(1);
      const [config] = http.request.mock.calls[0];
      expect(config).toMatchObject({
        method: 'GET',
        url: 'http://ai.test:5001/nutrition/dishes/pho_bo',
        params: { include_reference_values: 'true' },
        timeout: 4321,
        maxRedirects: 0,
        maxContentLength: NUTRITION_AI_MAX_RESPONSE_BYTES,
      });
      expect(config.headers?.['X-Internal-AI-Key']).toBe(KEY);
      expect(config.data).toBeUndefined();
    });

    it('sends include_reference_values=false explicitly', async () => {
      const { service, http } = await createService();
      http.request.mockReturnValue(of({ status: 200, data: dishPayload() }));
      await service.getDish('pho_bo', false);
      expect(http.request.mock.calls[0][0].params).toEqual({
        include_reference_values: 'false',
      });
    });

    it('POST portion sends exactly the given body as JSON', async () => {
      const { service, http } = await createService();
      http.request.mockReturnValue(
        of({
          status: 200,
          data: { official: false, portion: { nutrients: null } },
        }),
      );
      await service.getPortion('pho_bo', { unit: 'grams', amount: 350 });
      const [config] = http.request.mock.calls[0];
      expect(config.method).toBe('POST');
      expect(config.url).toBe(
        'http://ai.test:5001/nutrition/dishes/pho_bo/portion',
      );
      expect(config.data).toEqual({ unit: 'grams', amount: 350 });
      expect(config.headers?.['Content-Type']).toBe('application/json');
    });

    it('GET list and ingredient use their own paths', async () => {
      const { service, http } = await createService();
      http.request
        .mockReturnValueOnce(of({ status: 200, data: { dishes: [] } }))
        .mockReturnValueOnce(
          of({ status: 200, data: { official: true, ingredient: {} } }),
        );
      await service.listDishes();
      await service.getIngredient('onion_raw');
      expect(http.request.mock.calls.map(([c]) => c.url)).toEqual([
        'http://ai.test:5001/nutrition/dishes',
        'http://ai.test:5001/nutrition/ingredients/onion_raw',
      ]);
    });
  });

  describe('pass-through of the AI contract (Q155)', () => {
    it('returns the AI payload object itself: nothing recomputed, renamed or filled', async () => {
      const { service, http } = await createService();
      const payload = dishPayload();
      const snapshot = JSON.stringify(payload);
      http.request.mockReturnValue(of({ status: 200, data: payload }));

      const result = await service.getDish('pho_bo', false);

      expect(result).toBe(payload);
      expect(JSON.stringify(result)).toBe(snapshot);
      const nutrition = result.nutrition as Record<string, unknown>;
      expect(nutrition.per_100g).toBeNull();
      expect(nutrition.per_serving).toBeNull();
      expect(result.official).toBe(false);
      expect(result.reference_notice).toBeNull();
      expect(JSON.stringify(result)).not.toContain('available');
    });

    it('keeps official numbers and blockers exactly as sent', async () => {
      const { service, http } = await createService();
      const payload = {
        official: true,
        ingredient: {
          ingredient_id: 'onion_raw',
          per_100g: { energy_kcal: 40.0, protein_g: 1.1, fat_g: null },
          blockers: [],
        },
      };
      http.request.mockReturnValue(of({ status: 200, data: payload }));
      await expect(service.getIngredient('onion_raw')).resolves.toBe(payload);
    });
  });

  describe('error mapping', () => {
    async function errorFor(
      call: (s: NutritionService) => Promise<unknown>,
      error: unknown,
    ): Promise<HttpException> {
      const { service, http } = await createService();
      http.request.mockReturnValue(throwError(() => error));
      try {
        await call(service);
      } catch (e) {
        return e as HttpException;
      }
      throw new Error('expected a rejection');
    }

    const getDish = (s: NutritionService) => s.getDish('pho_bo', false);

    it('upstream 404 "not in dataset" for a dish -> 404', async () => {
      const err = await errorFor(
        getDish,
        upstreamError(404, { detail: 'dish pho_bo: not in dataset' }),
      );
      expect(err).toBeInstanceOf(NotFoundException);
      expect(err.message).toBe(NUTRITION_DISH_NOT_FOUND_MESSAGE);
    });

    it('upstream 404 "not in dataset" for an ingredient -> 404', async () => {
      const err = await errorFor(
        (s) => s.getIngredient('x'),
        upstreamError(404, { detail: 'ingredient x: not in dataset' }),
      );
      expect(err).toBeInstanceOf(NotFoundException);
      expect(err.message).toBe(NUTRITION_INGREDIENT_NOT_FOUND_MESSAGE);
    });

    it.each([
      ['route missing on the target app', { detail: 'Not Found' }],
      ['no body', undefined],
    ])('upstream 404 with %s -> 503 (misconfigured URL)', async (_l, data) => {
      const err = await errorFor(getDish, upstreamError(404, data));
      expect(err).toBeInstanceOf(ServiceUnavailableException);
    });

    it('upstream 404 on the dish list is never "not found"', async () => {
      const err = await errorFor(
        (s) => s.listDishes(),
        upstreamError(404, { detail: 'dish x: not in dataset' }),
      );
      expect(err).toBeInstanceOf(ServiceUnavailableException);
    });

    it.each([400, 413, 415, 422])('upstream %i -> 400', async (status) => {
      const err = await errorFor(
        getDish,
        upstreamError(status, { detail: [] }),
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toBe(NUTRITION_INVALID_INPUT_MESSAGE);
    });

    it.each([301, 302, 401, 403, 429, 500, 502, 503])(
      'upstream %i -> 503',
      async (status) => {
        const err = await errorFor(getDish, upstreamError(status, {}));
        expect(err).toBeInstanceOf(ServiceUnavailableException);
        expect(err.message).toBe(NUTRITION_UNAVAILABLE_MESSAGE);
      },
    );

    it.each(['ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND'])(
      'network error %s -> 503',
      async (code) => {
        const err = await errorFor(
          getDish,
          upstreamError(undefined, undefined, code),
        );
        expect(err).toBeInstanceOf(ServiceUnavailableException);
      },
    );
  });

  describe('responses that break the N2b contract -> 503', () => {
    it.each([
      ['dish: array', (s: NutritionService) => s.getDish('pho_bo', false), []],
      [
        'dish: HTML text',
        (s: NutritionService) => s.getDish('pho_bo', false),
        '<html>',
      ],
      ['dish: null', (s: NutritionService) => s.getDish('pho_bo', false), null],
      [
        'dish: no official',
        (s: NutritionService) => s.getDish('pho_bo', false),
        { nutrition: {} },
      ],
      [
        'dish: official not boolean',
        (s: NutritionService) => s.getDish('pho_bo', false),
        { official: 'false', nutrition: {} },
      ],
      [
        'dish: no nutrition',
        (s: NutritionService) => s.getDish('pho_bo', false),
        { official: false },
      ],
      [
        'portion: no portion',
        (s: NutritionService) =>
          s.getPortion('pho_bo', { unit: 'size', size: 'M' }),
        { official: false },
      ],
      [
        'ingredient: no ingredient',
        (s: NutritionService) => s.getIngredient('onion_raw'),
        { official: true },
      ],
      [
        'list: no dishes array',
        (s: NutritionService) => s.listDishes(),
        { dishes: {} },
      ],
    ])('%s', async (_label, call, data) => {
      const { service, http } = await createService();
      http.request.mockReturnValue(of({ status: 200, data }));
      await expect(call(service)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('not configured', () => {
    it('answers 503 on every route without calling the AI service', async () => {
      const { service, http } = await createService({
        ok: false,
        reason: 'NUTRITION_AI_SERVICE_URL is not set',
      });
      const calls = [
        () => service.listDishes(),
        () => service.getDish('pho_bo', false),
        () => service.getPortion('pho_bo', { unit: 'grams', amount: 1 }),
        () => service.getIngredient('onion_raw'),
      ];
      for (const call of calls) {
        await expect(call()).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
      }
      expect(http.request).not.toHaveBeenCalled();
    });

    it('logs the reason once at startup', async () => {
      await createService({
        ok: false,
        reason: 'NUTRITION_INTERNAL_AI_KEY is not set',
      });
      expect(logSpies[1]).toHaveBeenCalledWith(
        expect.stringContaining('NUTRITION_INTERNAL_AI_KEY is not set'),
      );
    });
  });
});
