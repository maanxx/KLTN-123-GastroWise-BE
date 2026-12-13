/**
 * Configuration of the AI Nutrition proxy (milestone N3a).
 *
 * The Nutrition API runs as its own AI app (`nutrition_main.py`, Modal app
 * `gastrowise-ai-nutrition`), separate from the production AI app reached via
 * `AI_SERVICE_URL`. Decision Q157: it has its own internal key, never the
 * production `INTERNAL_AI_KEY`.
 *
 * Mapping between Core and the AI nutrition app:
 * - `NUTRITION_AI_SERVICE_URL`  -> base URL of the nutrition app
 *   (local `http://127.0.0.1:5001`).
 * - `NUTRITION_INTERNAL_AI_KEY` -> value of `INTERNAL_AI_KEY` inside the
 *   nutrition app's own secret (`gastrowise-ai-nutrition-secrets`), sent as
 *   the `X-Internal-AI-Key` header.
 * - `NUTRITION_AI_TIMEOUT_MS`   -> optional request timeout.
 *
 * A missing or invalid value never crashes Core: the proxy is disabled and
 * every nutrition route answers 503.
 */

export const NUTRITION_AI_ENV = {
  url: 'NUTRITION_AI_SERVICE_URL',
  key: 'NUTRITION_INTERNAL_AI_KEY',
  timeoutMs: 'NUTRITION_AI_TIMEOUT_MS',
} as const;

export const NUTRITION_AI_CONFIG = Symbol('NUTRITION_AI_CONFIG');

export const NUTRITION_AI_DEFAULT_TIMEOUT_MS = 10000;
export const NUTRITION_AI_MIN_TIMEOUT_MS = 1000;
/** Below the gateway's 30 s proxy_read_timeout, so Core always answers first. */
export const NUTRITION_AI_MAX_TIMEOUT_MS = 25000;

export interface NutritionAiConfig {
  /** Origin + path prefix, without trailing slash. */
  baseUrl: string;
  key: string;
  timeoutMs: number;
}

export type NutritionAiConfigResult =
  | { ok: true; config: NutritionAiConfig }
  | { ok: false; reason: string };

type Env = Record<string, string | undefined>;

function parseBaseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // Credentials, query or fragment in the base URL would leak into logs or
  // change every request: refuse them.
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function parseTimeout(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return NUTRITION_AI_DEFAULT_TIMEOUT_MS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value)) return NUTRITION_AI_DEFAULT_TIMEOUT_MS;
  return Math.min(
    NUTRITION_AI_MAX_TIMEOUT_MS,
    Math.max(NUTRITION_AI_MIN_TIMEOUT_MS, value),
  );
}

/** Reads the proxy configuration. Reasons name variables, never values. */
export function resolveNutritionAiConfig(env: Env): NutritionAiConfigResult {
  const rawUrl = env[NUTRITION_AI_ENV.url]?.trim();
  if (!rawUrl) {
    return { ok: false, reason: `${NUTRITION_AI_ENV.url} is not set` };
  }
  const baseUrl = parseBaseUrl(rawUrl);
  if (!baseUrl) {
    return {
      ok: false,
      reason: `${NUTRITION_AI_ENV.url} must be an http(s) URL without credentials, query or fragment`,
    };
  }

  const key = env[NUTRITION_AI_ENV.key];
  if (!key || key.trim() === '') {
    return { ok: false, reason: `${NUTRITION_AI_ENV.key} is not set` };
  }
  const productionKey = env.INTERNAL_AI_KEY;
  if (productionKey && key === productionKey) {
    return {
      ok: false,
      reason: `${NUTRITION_AI_ENV.key} must differ from INTERNAL_AI_KEY (decision Q157)`,
    };
  }

  return {
    ok: true,
    config: {
      baseUrl,
      key,
      timeoutMs: parseTimeout(env[NUTRITION_AI_ENV.timeoutMs]),
    },
  };
}
