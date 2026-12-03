import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { normalizeCluster01RestaurantBatch } from '../../libs/shared/src/ingestion/cluster01-restaurant.normalizer';

function main() {
  const repoRoot = path.resolve(__dirname, '../..');
  const archivePath = path.join(repoRoot, 'temp/source/Cluster01.archive.gz');
  const extractedPath = path.join(
    repoRoot,
    '.temp/extracted/cluster01/restaurants.raw.json',
  );
  const outDir = path.join(repoRoot, '.temp/normalized/cluster01');

  if (!fs.existsSync(archivePath)) {
    throw new Error(`Missing source archive: ${archivePath}`);
  }
  if (!fs.existsSync(extractedPath)) {
    throw new Error(`Missing extracted raw JSON: ${extractedPath}`);
  }

  const archiveSha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(archivePath))
    .digest('hex');

  const rawRecords = JSON.parse(
    fs.readFileSync(extractedPath, 'utf-8'),
  ) as Array<Record<string, unknown>>;

  const batchResult = normalizeCluster01RestaurantBatch(rawRecords, {
    batchId: 'cluster01_gastrowise_restaurants_20261203',
  });

  fs.mkdirSync(outDir, { recursive: true });

  fs.writeFileSync(
    path.join(outDir, 'restaurants.normalized.json'),
    JSON.stringify(batchResult.normalizedRestaurants, null, 2),
    'utf-8',
  );

  fs.writeFileSync(
    path.join(outDir, 'restaurants.validation.json'),
    JSON.stringify(
      batchResult.validations.map((v) => ({
        recordIndex: v.recordIndex,
        externalSourceId: v.externalSourceId,
        tenQuan: v.tenQuan,
        classification: v.classification,
        errors: v.errors,
        warnings: v.warnings,
        unmappedFields: v.unmappedFields,
      })),
      null,
      2,
    ),
    'utf-8',
  );

  const summaryPayload = {
    generatedAt: new Date().toISOString(),
    databaseConnected: false,
    sourceArchive: {
      filename: 'Cluster01.archive.gz',
      sha256: archiveSha256,
      sourceCollection: 'gastrowise.restaurants',
      extractedCount: rawRecords.length,
    },
    ...batchResult.summary,
  };

  fs.writeFileSync(
    path.join(outDir, 'normalization-summary.json'),
    JSON.stringify(summaryPayload, null, 2),
    'utf-8',
  );

  console.log(JSON.stringify(summaryPayload, null, 2));
}

main();
