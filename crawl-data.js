/**
 * RETIRED LEGACY SCRAPER (`crawl-data.js`)
 *
 * This script has been retired under M10.2.2 Controlled Foody Data Ingestion:
 * - Direct database writes and `deleteMany({})` are strictly prohibited.
 * - Synthetic rating, review count, and coordinate fabrication are prohibited.
 * - Do not bypass anti-bot or CAPTCHA protections.
 *
 * Use the controlled ingestion pipeline instead:
 *   npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts --file=<RAW_JSON_PATH> --dry-run
 *
 * See `docs/data-ingestion/FOODY_INGESTION_GUIDE.md` for full instructions.
 */

function main() {
  console.error(
    '[RETIRED] crawl-data.js has been retired for database and data-integrity safety.',
  );
  console.error(
    'Direct MongoDB writes, deleteMany({}), and synthetic data fabrication are disabled.',
  );
  console.error(
    'Use `scripts/ingestion/ingest.ts --file=<PATH> --dry-run` (see docs/data-ingestion/FOODY_INGESTION_GUIDE.md).',
  );
  process.exit(1);
}

main();
