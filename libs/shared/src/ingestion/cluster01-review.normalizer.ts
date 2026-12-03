import {
  EXTERNAL_SOURCE_FOODY,
  IngestionValidationIssue,
} from './ingestion.types';

export type Cluster01ReviewClassification = 'VALID' | 'WARNING' | 'REJECTED';

export interface RestaurantLinkTarget {
  legacyMongoId: string;
  externalSource: string;
  externalSourceId: string;
  slug: string;
  status: 'open' | 'closed' | 'pending';
  requiresManualReview: boolean;
}

export interface NormalizedExternalReview {
  recordIndex: number;
  targetCollection: 'external_reviews';
  externalSource: string;
  externalSourceReviewId: string;
  originType: 'external_foody' | 'legacy_native_unverified_user';
  restaurantExternalSource: string;
  restaurantExternalSourceId: string;
  restaurantSlug: string;
  legacyRestaurantMongoId: string;
  nativeUserId: null;
  legacyExternalUserId: string | null;
  rawRating: number;
  ratingScale: '10_point' | '5_point';
  normalizedRating5: number;
  comment: string;
  images: string[];
  likes: number;
  aiSentimentLabel: string | null;
  aiSentimentScore: number | null;
  status: 'quarantined';
  requiresManualReview: true;
  quarantineReason: string;
  createdAt: string | null;
  updatedAt: string | null;
  ingestionBatchId: string;
}

export interface Cluster01ReviewValidationResult {
  recordIndex: number;
  externalSourceReviewId: string | null;
  restaurantExternalSourceId: string | null;
  classification: Cluster01ReviewClassification;
  isOrphan: boolean;
  isDuplicate: boolean;
  errors: IngestionValidationIssue[];
  warnings: IngestionValidationIssue[];
  candidate: NormalizedExternalReview | null;
}

export interface Cluster01ReviewBatchSummary {
  batchId: string;
  sourceCollection: 'gastrowise.reviews';
  targetCollection: 'external_reviews';
  totalExtracted: number;
  validCount: number;
  warningCount: number;
  rejectedCount: number;
  duplicateReviewCount: number;
  sameUserMultipleReviewCount: number;
  orphanCount: number;
  linkedToRestaurantsCount: number;
  unlinkedCount: number;
  externalFoodyCount: number;
  legacyNativeCount: number;
  quarantinedCount: number;
  issuesByErrorCode: Array<{
    errorCode: string;
    severity: 'error' | 'warning';
    count: number;
  }>;
}

export interface Cluster01ReviewBatchOutput {
  summary: Cluster01ReviewBatchSummary;
  normalizedReviews: NormalizedExternalReview[];
  validations: Cluster01ReviewValidationResult[];
}

function extractExtendedId(val: unknown): string {
  if (typeof val === 'string') {
    return val.trim();
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.$oid === 'string') {
      return obj.$oid.trim();
    }
  }
  return '';
}

function extractExtendedDate(val: unknown): string | null {
  if (typeof val === 'string') {
    return val.trim() || null;
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.$date === 'string') {
      return obj.$date.trim() || null;
    }
  }
  return null;
}

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function toFiniteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return undefined;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function normalizeCluster01ReviewRecord(
  payload: Record<string, unknown>,
  recordIndex: number,
  restaurantIndexByLegacyOid: Map<string, RestaurantLinkTarget>,
  batchId: string,
): Cluster01ReviewValidationResult {
  const errors: IngestionValidationIssue[] = [];
  const warnings: IngestionValidationIssue[] = [];

  const externalSourceReviewId = extractExtendedId(payload._id);
  if (!externalSourceReviewId) {
    errors.push({
      recordIndex,
      field: '_id',
      errorCode: 'MISSING_REVIEW_ID',
      reason: 'Missing legacy review _id.',
      severity: 'error',
    });
  }

  const legacyRestaurantMongoId = extractExtendedId(payload.restaurantId);
  const linkedRestaurant = legacyRestaurantMongoId
    ? restaurantIndexByLegacyOid.get(legacyRestaurantMongoId)
    : undefined;
  const isOrphan = !linkedRestaurant;

  if (isOrphan) {
    errors.push({
      recordIndex,
      field: 'restaurantId',
      errorCode: 'ORPHAN_RESTAURANT_REFERENCE',
      reason: `Review references unknown or missing restaurantId "${legacyRestaurantMongoId}".`,
      severity: 'error',
      sourceId: externalSourceReviewId || undefined,
    });
  }

  const hasNativeFields =
    payload.diemReview !== undefined || payload.noiDung !== undefined;
  const originType: NormalizedExternalReview['originType'] = hasNativeFields
    ? 'legacy_native_unverified_user'
    : 'external_foody';

  let rawRating = 0;
  let normalizedRating5 = 0;
  let ratingScale: '10_point' | '5_point' = '10_point';

  if (originType === 'legacy_native_unverified_user') {
    ratingScale = '5_point';
    const num = toFiniteNumber(payload.diemReview);
    if (num === undefined || num < 1 || num > 5) {
      errors.push({
        recordIndex,
        field: 'diemReview',
        errorCode: 'INVALID_RATING',
        reason: 'Legacy native diemReview must be in [1, 5].',
        severity: 'error',
        sourceId: externalSourceReviewId || undefined,
      });
    } else {
      rawRating = num;
      normalizedRating5 = Number(num.toFixed(1));
    }
    if (!payload.userId) {
      warnings.push({
        recordIndex,
        field: 'userId',
        errorCode: 'LEGACY_NATIVE_REVIEW_UNVERIFIED_USER',
        reason:
          'Legacy native-shaped review has no userId; quarantined in external_reviews instead of native reviews.',
        severity: 'warning',
        sourceId: externalSourceReviewId || undefined,
      });
    }
  } else {
    ratingScale = '10_point';
    const num = toFiniteNumber(payload.rating);
    if (num === undefined || num < 0 || num > 10) {
      errors.push({
        recordIndex,
        field: 'rating',
        errorCode: 'INVALID_RATING',
        reason:
          'External Foody review rating must be a finite number in [0, 10].',
        severity: 'error',
        sourceId: externalSourceReviewId || undefined,
      });
    } else {
      rawRating = num;
      normalizedRating5 = Math.max(
        0,
        Math.min(5, Number((num / 2).toFixed(1))),
      );
    }
  }

  const comment = normalizeText(
    originType === 'legacy_native_unverified_user'
      ? (payload.noiDung ?? payload.comment)
      : (payload.comment ?? payload.noiDung),
  );
  if (!comment) {
    warnings.push({
      recordIndex,
      field: 'comment',
      errorCode: 'MISSING_REVIEW_COMMENT',
      reason: 'Review comment text is empty; not fabricated.',
      severity: 'warning',
      sourceId: externalSourceReviewId || undefined,
    });
  }

  const legacyExternalUserId =
    typeof payload.userId === 'string' && payload.userId.trim()
      ? payload.userId.trim()
      : null;

  if (linkedRestaurant?.requiresManualReview) {
    warnings.push({
      recordIndex,
      field: 'restaurantId',
      errorCode: 'LINKED_RESTAURANT_QUARANTINED',
      reason:
        'Linked restaurant is quarantined (status=closed); review remains quarantined and non-public.',
      severity: 'warning',
      sourceId: externalSourceReviewId || undefined,
    });
  }

  if (errors.length > 0 || !linkedRestaurant) {
    return {
      recordIndex,
      externalSourceReviewId: externalSourceReviewId || null,
      restaurantExternalSourceId: linkedRestaurant?.externalSourceId ?? null,
      classification: 'REJECTED',
      isOrphan,
      isDuplicate: false,
      errors,
      warnings,
      candidate: null,
    };
  }

  const images = Array.isArray(payload.images)
    ? payload.images.filter(
        (img): img is string =>
          typeof img === 'string' && /^https?:\/\//i.test(img.trim()),
      )
    : [];

  const likes = Math.max(0, Math.floor(toFiniteNumber(payload.likes) ?? 0));

  const candidate: NormalizedExternalReview = {
    recordIndex,
    targetCollection: 'external_reviews',
    externalSource:
      originType === 'external_foody'
        ? EXTERNAL_SOURCE_FOODY
        : 'gastrowise_legacy',
    externalSourceReviewId,
    originType,
    restaurantExternalSource: linkedRestaurant.externalSource,
    restaurantExternalSourceId: linkedRestaurant.externalSourceId,
    restaurantSlug: linkedRestaurant.slug,
    legacyRestaurantMongoId,
    nativeUserId: null,
    legacyExternalUserId,
    rawRating,
    ratingScale,
    normalizedRating5,
    comment,
    images,
    likes,
    aiSentimentLabel:
      typeof payload.aiSentimentLabel === 'string'
        ? payload.aiSentimentLabel
        : null,
    aiSentimentScore: toFiniteNumber(payload.aiSentimentScore) ?? null,
    status: 'quarantined',
    requiresManualReview: true,
    quarantineReason: 'LINKED_RESTAURANT_QUARANTINED',
    createdAt: extractExtendedDate(payload.createdAt),
    updatedAt: extractExtendedDate(payload.updatedAt),
    ingestionBatchId: batchId,
  };

  return {
    recordIndex,
    externalSourceReviewId,
    restaurantExternalSourceId: linkedRestaurant.externalSourceId,
    classification: warnings.length > 0 ? 'WARNING' : 'VALID',
    isOrphan: false,
    isDuplicate: false,
    errors,
    warnings,
    candidate,
  };
}

export function normalizeCluster01ReviewBatch(
  records: Array<Record<string, unknown>>,
  restaurantLinks: RestaurantLinkTarget[],
  options: { batchId?: string } = {},
): Cluster01ReviewBatchOutput {
  const batchId = options.batchId ?? 'cluster01_reviews_20261203';
  const linkMap = new Map<string, RestaurantLinkTarget>();
  for (const link of restaurantLinks) {
    linkMap.set(link.legacyMongoId, link);
  }

  const seenReviewIds = new Set<string>();
  const seenCommentKeys = new Set<string>();
  const seenUserRestaurantKeys = new Set<string>();

  const validations: Cluster01ReviewValidationResult[] = [];
  const normalizedReviews: NormalizedExternalReview[] = [];

  let validCount = 0;
  let warningCount = 0;
  let rejectedCount = 0;
  let duplicateReviewCount = 0;
  let sameUserMultipleReviewCount = 0;
  let orphanCount = 0;
  let linkedToRestaurantsCount = 0;
  let externalFoodyCount = 0;
  let legacyNativeCount = 0;
  let quarantinedCount = 0;

  const issueCounts = new Map<
    string,
    { errorCode: string; severity: 'error' | 'warning'; count: number }
  >();

  for (let i = 0; i < records.length; i++) {
    const res = normalizeCluster01ReviewRecord(records[i], i, linkMap, batchId);

    if (res.isOrphan) {
      orphanCount++;
    } else {
      linkedToRestaurantsCount++;
    }

    // Duplicate review ID check
    if (
      res.externalSourceReviewId &&
      seenReviewIds.has(res.externalSourceReviewId)
    ) {
      res.isDuplicate = true;
      duplicateReviewCount++;
      res.errors.push({
        recordIndex: i,
        field: '_id',
        errorCode: 'DUPLICATE_REVIEW_ID',
        reason: `Duplicate review ID "${res.externalSourceReviewId}".`,
        severity: 'error',
        sourceId: res.externalSourceReviewId,
      });
      res.classification = 'REJECTED';
      res.candidate = null;
    } else if (res.externalSourceReviewId) {
      seenReviewIds.add(res.externalSourceReviewId);
    }

    // Exact duplicate (restaurant, comment) check
    if (res.candidate && res.candidate.comment) {
      const commentKey = `${res.candidate.restaurantExternalSourceId}|${res.candidate.comment.toLowerCase()}`;
      if (seenCommentKeys.has(commentKey)) {
        res.isDuplicate = true;
        duplicateReviewCount++;
        res.errors.push({
          recordIndex: i,
          field: 'comment',
          errorCode: 'DUPLICATE_EXTERNAL_REVIEW',
          reason: `Duplicate comment for restaurant ${res.candidate.restaurantExternalSourceId}.`,
          severity: 'error',
          sourceId: res.externalSourceReviewId ?? undefined,
        });
        res.classification = 'REJECTED';
        res.candidate = null;
      } else {
        seenCommentKeys.add(commentKey);
      }
    }

    // Multiple reviews by same external user on same restaurant (warning only)
    if (res.candidate && res.candidate.legacyExternalUserId) {
      const userRestKey = `${res.candidate.restaurantExternalSourceId}|${res.candidate.legacyExternalUserId}`;
      if (seenUserRestaurantKeys.has(userRestKey)) {
        sameUserMultipleReviewCount++;
        res.warnings.push({
          recordIndex: i,
          field: 'userId',
          errorCode: 'MULTIPLE_REVIEWS_SAME_EXTERNAL_USER',
          reason: `External user ${res.candidate.legacyExternalUserId} has multiple distinct reviews on restaurant ${res.candidate.restaurantExternalSourceId}.`,
          severity: 'warning',
          sourceId: res.externalSourceReviewId ?? undefined,
        });
        if (res.classification === 'VALID') {
          res.classification = 'WARNING';
        }
      } else {
        seenUserRestaurantKeys.add(userRestKey);
      }
    }

    if (res.classification === 'VALID') {
      validCount++;
    } else if (res.classification === 'WARNING') {
      warningCount++;
    } else {
      rejectedCount++;
    }

    if (res.candidate) {
      normalizedReviews.push(res.candidate);
      quarantinedCount++;
      if (res.candidate.originType === 'external_foody') {
        externalFoodyCount++;
      } else {
        legacyNativeCount++;
      }
    }

    for (const issue of [...res.errors, ...res.warnings]) {
      const cur = issueCounts.get(issue.errorCode);
      if (cur) {
        cur.count++;
      } else {
        issueCounts.set(issue.errorCode, {
          errorCode: issue.errorCode,
          severity: issue.severity === 'error' ? 'error' : 'warning',
          count: 1,
        });
      }
    }

    validations.push(res);
  }

  return {
    summary: {
      batchId,
      sourceCollection: 'gastrowise.reviews',
      targetCollection: 'external_reviews',
      totalExtracted: records.length,
      validCount,
      warningCount,
      rejectedCount,
      duplicateReviewCount,
      sameUserMultipleReviewCount,
      orphanCount,
      linkedToRestaurantsCount,
      unlinkedCount: orphanCount,
      externalFoodyCount,
      legacyNativeCount,
      quarantinedCount,
      issuesByErrorCode: Array.from(issueCounts.values()).sort(
        (a, b) => b.count - a.count,
      ),
    },
    normalizedReviews,
    validations,
  };
}
