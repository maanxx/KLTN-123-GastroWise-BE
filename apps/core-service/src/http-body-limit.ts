import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * Express defaults JSON bodies to 100 KB, below what
 * ValidateRestaurantDataQualityDto accepts (rawContent up to 2 MiB,
 * records up to 5000). Keep this above that ceiling and below the
 * gateway's client_max_body_size (10M).
 */
export const CORE_JSON_BODY_LIMIT = '3mb';

export function applyCoreBodyLimits(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: CORE_JSON_BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: CORE_JSON_BODY_LIMIT, extended: true });
}
