import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  normalizeCluster01ReviewBatch,
  RestaurantLinkTarget,
} from '../../libs/shared/src/ingestion/cluster01-review.normalizer';
import type { Cluster01NormalizedRestaurant } from '../../libs/shared/src/ingestion/cluster01-restaurant.normalizer';

function main() {
  const repoRoot = path.resolve(__dirname, '../..');
  const archivePath = path.join(repoRoot, 'temp/source/Cluster01.archive.gz');
  const extractedDir = path.join(repoRoot, '.temp/extracted/cluster01');
  const normDir = path.join(repoRoot, '.temp/normalized/cluster01');

  const restaurantsNormPath = path.join(normDir, 'restaurants.normalized.json');
  const reviewsRawPath = path.join(extractedDir, 'reviews.raw.json');
  const inventoryPath = path.join(extractedDir, 'archive-inventory.json');

  for (const required of [
    archivePath,
    restaurantsNormPath,
    reviewsRawPath,
    inventoryPath,
  ]) {
    if (!fs.existsSync(required)) {
      throw new Error(`Missing required artifact: ${required}`);
    }
  }

  const archiveSha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(archivePath))
    .digest('hex');

  const normalizedRestaurants = JSON.parse(
    fs.readFileSync(restaurantsNormPath, 'utf8'),
  ) as Cluster01NormalizedRestaurant[];

  const restaurantLinks: RestaurantLinkTarget[] = [];
  for (const r of normalizedRestaurants) {
    const legacyMongoId = r.rawPreserved?.sourceMetadata?.legacyMongoId;
    if (typeof legacyMongoId === 'string' && legacyMongoId) {
      restaurantLinks.push({
        legacyMongoId,
        externalSource: r.externalSource,
        externalSourceId: r.externalSourceId,
        slug: r.slug,
        status: r.status,
        requiresManualReview: Boolean(r.requiresManualReview),
      });
    }
  }

  const rawReviews = JSON.parse(
    fs.readFileSync(reviewsRawPath, 'utf8'),
  ) as Array<Record<string, unknown>>;

  const reviewBatch = normalizeCluster01ReviewBatch(
    rawReviews,
    restaurantLinks,
    {
      batchId: 'cluster01_reviews_20261203',
    },
  );

  fs.mkdirSync(normDir, { recursive: true });

  fs.writeFileSync(
    path.join(normDir, 'reviews.normalized.json'),
    JSON.stringify(reviewBatch.normalizedReviews, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(normDir, 'reviews.validation.json'),
    JSON.stringify(
      reviewBatch.validations.map((v) => ({
        recordIndex: v.recordIndex,
        externalSourceReviewId: v.externalSourceReviewId,
        restaurantExternalSourceId: v.restaurantExternalSourceId,
        classification: v.classification,
        isOrphan: v.isOrphan,
        isDuplicate: v.isDuplicate,
        errors: v.errors,
        warnings: v.warnings,
      })),
      null,
      2,
    ),
    'utf8',
  );
  fs.writeFileSync(
    path.join(normDir, 'reviews.summary.json'),
    JSON.stringify(reviewBatch.summary, null, 2),
    'utf8',
  );

  const inventory = JSON.parse(
    fs.readFileSync(inventoryPath, 'utf8'),
  ) as Array<{ namespace: string; count: number }>;

  const globalSummary = {
    generatedAt: new Date().toISOString(),
    databaseConnected: false,
    archivePath: 'temp/source/Cluster01.archive.gz',
    archiveSha256,
    discoveredNamespaces: inventory.length,
    collections: {
      'gastrowise.restaurants': {
        decision: 'NORMALIZE',
        count: normalizedRestaurants.length,
        quarantinedCount: normalizedRestaurants.filter(
          (r) => r.status === 'closed' && r.requiresManualReview === true,
        ).length,
        status: 'NORMALIZED_AND_LOCAL_IMPORTED_M10_2_5',
      },
      'gastrowise.reviews': {
        decision: 'NORMALIZE',
        ...reviewBatch.summary,
      },
      'gastrowise.menu_items': {
        decision: 'DEFER',
        count: 0,
        reason:
          'Empty collection (0 records); separate menu acquisition needed.',
      },
      excludedCollections: inventory
        .filter(
          (c) =>
            ![
              'gastrowise.restaurants',
              'gastrowise.reviews',
              'gastrowise.menu_items',
            ].includes(c.namespace),
        )
        .map((c) => ({
          namespace: c.namespace,
          count: c.count,
          decision: 'EXCLUDE',
        })),
    },
  };

  fs.writeFileSync(
    path.join(normDir, 'full-archive-normalization-summary.json'),
    JSON.stringify(globalSummary, null, 2),
    'utf8',
  );

  console.log(JSON.stringify(globalSummary, null, 2));
}

main();
