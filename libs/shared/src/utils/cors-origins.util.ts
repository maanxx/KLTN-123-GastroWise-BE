const EXACT_ORIGIN_REGEX = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;

export const LOCAL_DEV_CORS_ORIGINS: readonly string[] = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  'http://localhost:3003',
  'http://localhost:8080',
  'http://localhost:8081',
  'http://localhost:19006',
];

export function normalizeExplicitOrigin(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '*') {
    return null;
  }
  if (!EXACT_ORIGIN_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Resolves the explicit CORS origin allowlist for NestJS services.
 *
 * Security rules:
 * - Wildcard '*' and non-origin / regex patterns are always rejected.
 * - In production (NODE_ENV=production), local/demo defaults are NEVER injected;
 *   only explicitly configured origins from ALLOWED_ORIGINS, CORS_ALLOWED_ORIGINS,
 *   and FRONTEND_URL are permitted (fail-closed if none are configured).
 * - In non-production environments, LOCAL_DEV_CORS_ORIGINS are included alongside
 *   explicitly configured origins for local development convenience.
 */
export function resolveCorsAllowedOrigins(
  env: Record<string, string | undefined>,
): string[] {
  const isProduction =
    (env.NODE_ENV || '').trim().toLowerCase() === 'production';

  const rawConfigured = [
    ...(env.CORS_ALLOWED_ORIGINS ? env.CORS_ALLOWED_ORIGINS.split(',') : []),
    ...(env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',') : []),
    ...(env.FRONTEND_URL ? [env.FRONTEND_URL] : []),
  ];

  const explicitOrigins = rawConfigured
    .map(normalizeExplicitOrigin)
    .filter((origin): origin is string => origin !== null);

  if (isProduction) {
    return Array.from(new Set(explicitOrigins));
  }

  return Array.from(new Set([...LOCAL_DEV_CORS_ORIGINS, ...explicitOrigins]));
}
