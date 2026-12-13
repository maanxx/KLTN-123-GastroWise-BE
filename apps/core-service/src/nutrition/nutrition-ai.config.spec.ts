import {
  NUTRITION_AI_DEFAULT_TIMEOUT_MS,
  NUTRITION_AI_MAX_TIMEOUT_MS,
  NUTRITION_AI_MIN_TIMEOUT_MS,
  resolveNutritionAiConfig,
} from './nutrition-ai.config';

const NUTRITION_KEY = 'nutrition-key-for-config-spec-only';
const PRODUCTION_KEY = 'production-key-for-config-spec-only';

function env(overrides: Record<string, string | undefined> = {}) {
  return {
    NUTRITION_AI_SERVICE_URL: 'http://127.0.0.1:5001',
    NUTRITION_INTERNAL_AI_KEY: NUTRITION_KEY,
    INTERNAL_AI_KEY: PRODUCTION_KEY,
    ...overrides,
  };
}

describe('resolveNutritionAiConfig (N3a, decision Q157)', () => {
  it('accepts a URL and a dedicated key, with the default timeout', () => {
    expect(resolveNutritionAiConfig(env())).toEqual({
      ok: true,
      config: {
        baseUrl: 'http://127.0.0.1:5001',
        key: NUTRITION_KEY,
        timeoutMs: NUTRITION_AI_DEFAULT_TIMEOUT_MS,
      },
    });
  });

  it('keeps a path prefix and drops trailing slashes', () => {
    const result = resolveNutritionAiConfig(
      env({ NUTRITION_AI_SERVICE_URL: 'https://ai.example.test/base///' }),
    );
    expect(result.ok && result.config.baseUrl).toBe(
      'https://ai.example.test/base',
    );
  });

  it.each([
    ['unset', undefined],
    ['blank', '   '],
    ['not a URL', 'nutrition-app'],
    ['non-http scheme', 'ftp://127.0.0.1:5001'],
    ['credentials in URL', 'http://user:pass@127.0.0.1:5001'],
    ['query string', 'http://127.0.0.1:5001?x=1'],
    ['fragment', 'http://127.0.0.1:5001#x'],
  ])('is disabled when NUTRITION_AI_SERVICE_URL is %s', (_label, url) => {
    const result = resolveNutritionAiConfig(
      env({ NUTRITION_AI_SERVICE_URL: url }),
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('NUTRITION_AI_SERVICE_URL');
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('is disabled when NUTRITION_INTERNAL_AI_KEY is %s', (_label, key) => {
    const result = resolveNutritionAiConfig(
      env({ NUTRITION_INTERNAL_AI_KEY: key }),
    );
    expect(result).toEqual({
      ok: false,
      reason: 'NUTRITION_INTERNAL_AI_KEY is not set',
    });
  });

  it('never falls back to the production AI URL or key', () => {
    const result = resolveNutritionAiConfig({
      AI_SERVICE_URL: 'http://127.0.0.1:5000',
      INTERNAL_AI_KEY: PRODUCTION_KEY,
    });
    expect(result.ok).toBe(false);
  });

  it('refuses the production INTERNAL_AI_KEY as nutrition key, without echoing it', () => {
    const result = resolveNutritionAiConfig(
      env({ NUTRITION_INTERNAL_AI_KEY: PRODUCTION_KEY }),
    );
    expect(result.ok).toBe(false);
    const reason = !result.ok ? result.reason : '';
    expect(reason).toContain('must differ from INTERNAL_AI_KEY');
    expect(reason).not.toContain(PRODUCTION_KEY);
  });

  it('works when the production key is not set at all', () => {
    expect(
      resolveNutritionAiConfig(env({ INTERNAL_AI_KEY: undefined })).ok,
    ).toBe(true);
  });

  it.each([
    [undefined, NUTRITION_AI_DEFAULT_TIMEOUT_MS],
    ['', NUTRITION_AI_DEFAULT_TIMEOUT_MS],
    ['abc', NUTRITION_AI_DEFAULT_TIMEOUT_MS],
    ['1500.5', NUTRITION_AI_DEFAULT_TIMEOUT_MS],
    ['5000', 5000],
    ['10', NUTRITION_AI_MIN_TIMEOUT_MS],
    ['600000', NUTRITION_AI_MAX_TIMEOUT_MS],
  ])('timeout %p -> %p ms', (raw, expected) => {
    const result = resolveNutritionAiConfig(
      env({ NUTRITION_AI_TIMEOUT_MS: raw }),
    );
    expect(result.ok && result.config.timeoutMs).toBe(expected);
  });
});
