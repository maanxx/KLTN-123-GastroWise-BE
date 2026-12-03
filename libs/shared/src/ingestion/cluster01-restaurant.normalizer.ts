import { parseValidCoordinatePair, toGeoJsonPoint } from '../utils/geo.utils';
import { formatRestaurantTagsString } from '../utils/restaurant-normalizer.util';
import { resolveUpstreamRestaurantStatus } from './ingestion.normalizer';
import {
  EXTERNAL_SOURCE_FOODY,
  IngestionValidationIssue,
  NormalizedRestaurantCandidate,
} from './ingestion.types';

export type Cluster01ValidationClassification =
  | 'VALID'
  | 'WARNING'
  | 'REJECTED';

export interface Cluster01NormalizedRestaurant
  extends NormalizedRestaurantCandidate {
  reviewsCount: 0;
  importedRating: number;
  importedRawRating: number;
  importedRatingScale: '10_point';
  ratingSource: 'imported' | 'none';
  isVerified: false;
  isFeatured: false;
  normalizedNameAddressKey: string;
}

export interface Cluster01RecordValidationResult {
  recordIndex: number;
  externalSourceId: string | null;
  tenQuan: string | null;
  classification: Cluster01ValidationClassification;
  errors: IngestionValidationIssue[];
  warnings: IngestionValidationIssue[];
  unmappedFields: string[];
  candidate: Cluster01NormalizedRestaurant | null;
}

export interface Cluster01NormalizationSummary {
  batchId: string;
  sourceCollection: 'gastrowise.restaurants';
  totalExtracted: number;
  validCount: number;
  warningCount: number;
  rejectedCount: number;
  duplicateCount: number;
  quarantinedCount: number;
  missingFieldCounts: Record<string, number>;
  invalidFieldCounts: Record<string, number>;
  issuesByErrorCode: Array<{
    errorCode: string;
    severity: 'error' | 'warning';
    count: number;
  }>;
}

export interface Cluster01BatchNormalizationOutput {
  summary: Cluster01NormalizationSummary;
  normalizedRestaurants: Cluster01NormalizedRestaurant[];
  validations: Cluster01RecordValidationResult[];
}

const KNOWN_LEGACY_FIELDS = new Set([
  '_id',
  'restaurantId',
  'tenQuan',
  'diaChi',
  'khuVuc',
  'quan',
  'thanhPho',
  'lat',
  'lon',
  'location',
  'diemTrungBinh',
  'reviewsCount',
  'giaMin',
  'giaMax',
  'priceRange',
  'cuisines',
  'tags',
  'openingTime',
  'avatarUrl',
  'urlGoc',
  'slug',
  'contactPhone',
  'isVerified',
  'isFeatured',
  'updatedAt',
  'status',
]);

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

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function slugifyVietnamese(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function deriveCityIdFromLegacy(
  thanhPho: string,
  diaChi: string,
): string | undefined {
  const combined = `${thanhPho} ${diaChi}`;
  if (/hồ chí minh|ho chi minh|tp\.?\s?hcm|tphcm|sài gòn/i.test(combined)) {
    return 'hcmc';
  }
  if (/hà nội|ha noi|hanoi/i.test(combined)) {
    return 'hanoi';
  }
  return thanhPho ? slugifyVietnamese(thanhPho) || thanhPho : undefined;
}

function isValidOpeningHoursFormat(value: string): boolean {
  const match = value.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) {
    return false;
  }
  const h1 = Number(match[1]);
  const m1 = Number(match[2]);
  const h2 = Number(match[3]);
  const m2 = Number(match[4]);
  return (
    h1 >= 0 &&
    h1 <= 23 &&
    m1 >= 0 &&
    m1 <= 59 &&
    h2 >= 0 &&
    h2 <= 23 &&
    m2 >= 0 &&
    m2 <= 59
  );
}

function deduplicateTags(cuisines: unknown, rawTags: unknown): string {
  const seen = new Set<string>();
  const collected: string[] = [];

  const pushPiece = (piece: string) => {
    const trimmed = normalizeText(piece);
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      collected.push(trimmed);
    }
  };

  if (Array.isArray(cuisines)) {
    for (const entry of cuisines) {
      if (typeof entry === 'string') {
        for (const part of entry.split(',')) {
          pushPiece(part);
        }
      }
    }
  }

  if (typeof rawTags === 'string') {
    for (const part of rawTags.split(',')) {
      pushPiece(part);
    }
  } else if (Array.isArray(rawTags)) {
    for (const entry of rawTags) {
      if (typeof entry === 'string') {
        for (const part of entry.split(',')) {
          pushPiece(part);
        }
      }
    }
  }

  return formatRestaurantTagsString(collected);
}

function extractExtendedJsonValue(val: unknown): string | undefined {
  if (typeof val === 'string') {
    return val;
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.$oid === 'string') {
      return obj.$oid;
    }
    if (typeof obj.$date === 'string') {
      return obj.$date;
    }
  }
  return undefined;
}

export function normalizeCluster01RestaurantRecord(
  payload: Record<string, unknown>,
  recordIndex: number,
  batchId: string,
): Cluster01RecordValidationResult {
  const errors: IngestionValidationIssue[] = [];
  const warnings: IngestionValidationIssue[] = [];

  const externalSourceId = normalizeText(
    typeof payload.restaurantId === 'string'
      ? payload.restaurantId
      : typeof payload.restaurantId === 'number'
        ? String(payload.restaurantId)
        : '',
  );
  if (!externalSourceId) {
    errors.push({
      recordIndex,
      field: 'restaurantId',
      errorCode: 'MISSING_EXTERNAL_ID',
      reason: 'Missing required legacy restaurantId.',
      severity: 'error',
    });
  }

  const tenQuan = normalizeText(payload.tenQuan);
  if (!tenQuan) {
    errors.push({
      recordIndex,
      field: 'tenQuan',
      errorCode: 'MISSING_NAME',
      reason: 'Missing required restaurant name (tenQuan).',
      severity: 'error',
      sourceId: externalSourceId || undefined,
    });
  }

  // Unmapped legacy fields check
  const unmappedFields = Object.keys(payload).filter(
    (k) => !KNOWN_LEGACY_FIELDS.has(k),
  );
  if (unmappedFields.length > 0) {
    warnings.push({
      recordIndex,
      field: unmappedFields.join(','),
      errorCode: 'UNMAPPED_LEGACY_FIELDS',
      reason: `Unmapped legacy fields preserved in sourceMetadata: ${unmappedFields.join(', ')}`,
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  }

  // Address & cityId
  const rawDiaChi = normalizeText(payload.diaChi);
  const quan = normalizeText(payload.quan);
  const khuVuc = normalizeText(payload.khuVuc);
  const thanhPho = normalizeText(payload.thanhPho);

  let diaChi = rawDiaChi;
  if (!diaChi) {
    warnings.push({
      recordIndex,
      field: 'diaChi',
      errorCode: 'MISSING_ADDRESS',
      reason: 'Restaurant address (diaChi) is missing.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  } else {
    const parts = [rawDiaChi];
    if (quan && !rawDiaChi.toLowerCase().includes(quan.toLowerCase())) {
      parts.push(quan);
    }
    if (thanhPho && !rawDiaChi.toLowerCase().includes(thanhPho.toLowerCase())) {
      parts.push(thanhPho);
    }
    diaChi = parts.join(', ');
  }

  const cityId = deriveCityIdFromLegacy(thanhPho, rawDiaChi);

  // Coordinates & GeoJSON Point
  const rawCoordsProvided =
    payload.lat !== undefined ||
    payload.lon !== undefined ||
    payload.location !== undefined;
  const coordPair = parseValidCoordinatePair(payload.lat, payload.lon);
  const location = coordPair
    ? toGeoJsonPoint(coordPair.lat, coordPair.lon)
    : null;
  if (!coordPair && rawCoordsProvided) {
    warnings.push({
      recordIndex,
      field: 'lat/lon',
      errorCode: 'INVALID_COORDINATES',
      reason:
        'Coordinates are missing, out of range, or [0,0]; location set to null.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  } else if (!coordPair) {
    warnings.push({
      recordIndex,
      field: 'lat/lon',
      errorCode: 'MISSING_COORDINATES',
      reason: 'Coordinates are missing; location set to null.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  }

  // Ratings: Foody 10-point -> GastroWise 5-point
  const rawRatingNum = toFiniteNumber(payload.diemTrungBinh);
  let diemTrungBinh = 0;
  let rawRating = 0;
  let ratingSource: 'imported' | 'none' = 'none';

  if (
    payload.diemTrungBinh !== undefined &&
    payload.diemTrungBinh !== null &&
    (rawRatingNum === undefined || rawRatingNum < 0 || rawRatingNum > 10)
  ) {
    errors.push({
      recordIndex,
      field: 'diemTrungBinh',
      errorCode: 'INVALID_RATING',
      reason: 'Legacy diemTrungBinh must be a finite number in [0, 10].',
      severity: 'error',
      sourceId: externalSourceId || undefined,
      originalValue: payload.diemTrungBinh,
    });
  } else if (rawRatingNum !== undefined) {
    rawRating = rawRatingNum;
    if (rawRatingNum > 0) {
      diemTrungBinh = Math.max(
        0,
        Math.min(5, Number((rawRatingNum / 2).toFixed(1))),
      );
      ratingSource = 'imported';
    }
  }

  // Review count: legacy reviewsCount -> foodyReviewsCount; Core reviewsCount = 0
  const legacyReviewsCount = toFiniteNumber(payload.reviewsCount);
  if (
    payload.reviewsCount !== undefined &&
    payload.reviewsCount !== null &&
    (legacyReviewsCount === undefined || legacyReviewsCount < 0)
  ) {
    errors.push({
      recordIndex,
      field: 'reviewsCount',
      errorCode: 'INVALID_REVIEW_COUNT',
      reason: 'Legacy reviewsCount must be a non-negative finite number.',
      severity: 'error',
      sourceId: externalSourceId || undefined,
      originalValue: payload.reviewsCount,
    });
  }

  // Pricing validation
  const giaMin = toFiniteNumber(payload.giaMin);
  const giaMax = toFiniteNumber(payload.giaMax);
  const rawPriceRange = normalizeText(payload.priceRange);
  let giaCa = '';

  if (
    (giaMin !== undefined && giaMin < 0) ||
    (giaMax !== undefined && giaMax < 0) ||
    (giaMin !== undefined && giaMax !== undefined && giaMin > giaMax)
  ) {
    warnings.push({
      recordIndex,
      field: 'giaMin/giaMax',
      errorCode: 'INVALID_PRICE_RANGE',
      reason: 'Price range is negative or giaMin > giaMax; giaCa cleared.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  } else if (
    giaMin !== undefined &&
    giaMax !== undefined &&
    giaMin > 0 &&
    giaMax > 0
  ) {
    giaCa =
      rawPriceRange ||
      `${giaMin.toLocaleString('vi-VN')}đ - ${giaMax.toLocaleString('vi-VN')}đ`;
  } else if (rawPriceRange) {
    giaCa = rawPriceRange;
  } else {
    warnings.push({
      recordIndex,
      field: 'giaMin/giaMax',
      errorCode: 'MISSING_PRICE',
      reason: 'Price range is missing or 0; giaCa left empty.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  }

  // Categories & tags
  const tags = deduplicateTags(payload.cuisines, payload.tags);
  if (!tags) {
    warnings.push({
      recordIndex,
      field: 'tags/cuisines',
      errorCode: 'MISSING_TAGS',
      reason: 'Both cuisines and tags are empty.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  }

  // Opening hours
  const rawOpeningTime = normalizeText(payload.openingTime);
  let gioMoCua = '';
  if (!rawOpeningTime) {
    warnings.push({
      recordIndex,
      field: 'openingTime',
      errorCode: 'MISSING_OPENING_HOURS',
      reason: 'Opening hours (openingTime) are missing.',
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  } else if (!isValidOpeningHoursFormat(rawOpeningTime)) {
    warnings.push({
      recordIndex,
      field: 'openingTime',
      errorCode: 'INVALID_OPENING_HOURS',
      reason: `Opening hours "${rawOpeningTime}" do not match valid HH:MM - HH:MM format.`,
      severity: 'warning',
      sourceId: externalSourceId || undefined,
    });
  } else {
    gioMoCua = rawOpeningTime;
  }

  // Source URL & slug
  const rawUrlGoc = normalizeText(payload.urlGoc ?? payload.url);
  let urlGoc = '';
  if (rawUrlGoc) {
    if (rawUrlGoc.startsWith('/')) {
      urlGoc = `https://www.foody.vn${rawUrlGoc}`;
    } else if (isValidHttpUrl(rawUrlGoc)) {
      urlGoc = rawUrlGoc;
    } else {
      errors.push({
        recordIndex,
        field: 'urlGoc',
        errorCode: 'MALFORMED_URL',
        reason:
          'Source URL must be a valid HTTP(S) URL or Foody relative path.',
        severity: 'error',
        sourceId: externalSourceId || undefined,
        originalValue: rawUrlGoc,
      });
    }
  }

  const slug =
    normalizeText(payload.slug) || (tenQuan ? slugifyVietnamese(tenQuan) : '');

  // Avatar URL
  const rawAvatarUrl = normalizeText(payload.avatarUrl);
  let avatarUrl = '';
  if (rawAvatarUrl) {
    if (isValidHttpUrl(rawAvatarUrl)) {
      avatarUrl = rawAvatarUrl;
    } else {
      warnings.push({
        recordIndex,
        field: 'avatarUrl',
        errorCode: 'INVALID_AVATAR_URL',
        reason: 'Avatar URL is not a valid HTTP(S) URL; cleared.',
        severity: 'warning',
        sourceId: externalSourceId || undefined,
      });
    }
  }

  // Contact phone (clean trailing commas/semicolons)
  const contactPhone = normalizeText(payload.contactPhone).replace(
    /[,;\s]+$/g,
    '',
  );

  // Status resolution (fail-closed)
  const statusResolution = resolveUpstreamRestaurantStatus(
    payload,
    recordIndex,
    externalSourceId,
  );
  if (statusResolution.issue) {
    warnings.push(statusResolution.issue);
  }

  if (errors.length > 0) {
    return {
      recordIndex,
      externalSourceId: externalSourceId || null,
      tenQuan: tenQuan || null,
      classification: 'REJECTED',
      errors,
      warnings,
      unmappedFields,
      candidate: null,
    };
  }

  const normalizedNameAddressKey = `${slugifyVietnamese(tenQuan)}|${slugifyVietnamese(diaChi)}`;

  const candidate: Cluster01NormalizedRestaurant = {
    recordIndex,
    externalSource: EXTERNAL_SOURCE_FOODY,
    externalSourceId,
    tenQuan,
    diaChi,
    cityId,
    ...(coordPair ? { lat: coordPair.lat, lon: coordPair.lon } : {}),
    location,
    coordsValid: coordPair !== null,
    diemTrungBinh,
    rawRating,
    ratingScale: '10_point',
    _ratingNormalized: true,
    importedRating: diemTrungBinh,
    importedRawRating: rawRating,
    importedRatingScale: '10_point',
    ratingSource,
    foodyReviewsCount: legacyReviewsCount ?? 0,
    reviewsCount: 0,
    giaCa,
    gioMoCua,
    tags,
    avatarUrl,
    urlGoc,
    slug,
    contactPhone,
    status: statusResolution.status,
    requiresManualReview: statusResolution.requiresManualReview,
    ...(statusResolution.quarantineReason
      ? { quarantineReason: statusResolution.quarantineReason }
      : {}),
    isVerified: false,
    isFeatured: false,
    ingestionBatchId: batchId,
    normalizedNameAddressKey,
    rawPreserved: {
      name: typeof payload.tenQuan === 'string' ? payload.tenQuan : undefined,
      address: typeof payload.diaChi === 'string' ? payload.diaChi : undefined,
      phone:
        typeof payload.contactPhone === 'string'
          ? payload.contactPhone
          : undefined,
      url: rawUrlGoc || undefined,
      avatarUrl: rawAvatarUrl || undefined,
      rating: payload.diemTrungBinh,
      reviewCount: payload.reviewsCount,
      sourceMetadata: {
        legacyArchiveSource: 'cluster01_gastrowise_restaurants',
        legacyMongoId: extractExtendedJsonValue(payload._id),
        legacyUpdatedAt: extractExtendedJsonValue(payload.updatedAt),
        quan: quan || undefined,
        khuVuc: khuVuc || null,
        thanhPho: thanhPho || undefined,
        giaMin,
        giaMax,
        priceRange: rawPriceRange || undefined,
        legacyIsVerified: payload.isVerified === true ? true : undefined,
        legacyIsFeatured: payload.isFeatured === true ? true : undefined,
      },
    },
  };

  return {
    recordIndex,
    externalSourceId,
    tenQuan,
    classification: warnings.length > 0 ? 'WARNING' : 'VALID',
    errors,
    warnings,
    unmappedFields,
    candidate,
  };
}

export function normalizeCluster01RestaurantBatch(
  records: Array<Record<string, unknown>>,
  options: { batchId?: string } = {},
): Cluster01BatchNormalizationOutput {
  const batchId = options.batchId ?? 'cluster01_restaurants_20261203';
  const seenIds = new Set<string>();
  const validations: Cluster01RecordValidationResult[] = [];
  const normalizedRestaurants: Cluster01NormalizedRestaurant[] = [];

  let validCount = 0;
  let warningCount = 0;
  let rejectedCount = 0;
  let duplicateCount = 0;
  let quarantinedCount = 0;

  const missingFieldCounts: Record<string, number> = {};
  const invalidFieldCounts: Record<string, number> = {};
  const errorCodeCounts = new Map<
    string,
    { errorCode: string; severity: 'error' | 'warning'; count: number }
  >();

  for (let i = 0; i < records.length; i++) {
    const res = normalizeCluster01RestaurantRecord(records[i], i, batchId);

    // Intra-batch duplicate externalSourceId check
    if (res.externalSourceId && seenIds.has(res.externalSourceId)) {
      duplicateCount++;
      const dupError: IngestionValidationIssue = {
        recordIndex: i,
        field: 'restaurantId',
        errorCode: 'DUPLICATE_EXTERNAL_ID',
        reason: `Duplicate restaurantId "${res.externalSourceId}" within Cluster01 batch.`,
        severity: 'error',
        sourceId: res.externalSourceId,
      };
      res.errors.push(dupError);
      res.classification = 'REJECTED';
      res.candidate = null;
    } else if (res.externalSourceId) {
      seenIds.add(res.externalSourceId);
    }

    if (res.classification === 'VALID') {
      validCount++;
    } else if (res.classification === 'WARNING') {
      warningCount++;
    } else {
      rejectedCount++;
    }

    if (res.candidate) {
      normalizedRestaurants.push(res.candidate);
      if (res.candidate.requiresManualReview) {
        quarantinedCount++;
      }
    }

    for (const issue of [...res.errors, ...res.warnings]) {
      const existing = errorCodeCounts.get(issue.errorCode);
      if (existing) {
        existing.count++;
      } else {
        errorCodeCounts.set(issue.errorCode, {
          errorCode: issue.errorCode,
          severity: issue.severity === 'error' ? 'error' : 'warning',
          count: 1,
        });
      }

      if (issue.errorCode.startsWith('MISSING_')) {
        missingFieldCounts[issue.field] =
          (missingFieldCounts[issue.field] ?? 0) + 1;
      } else if (
        issue.errorCode.startsWith('INVALID_') ||
        issue.errorCode === 'MALFORMED_URL'
      ) {
        invalidFieldCounts[issue.field] =
          (invalidFieldCounts[issue.field] ?? 0) + 1;
      }
    }

    validations.push(res);
  }

  return {
    summary: {
      batchId,
      sourceCollection: 'gastrowise.restaurants',
      totalExtracted: records.length,
      validCount,
      warningCount,
      rejectedCount,
      duplicateCount,
      quarantinedCount,
      missingFieldCounts,
      invalidFieldCounts,
      issuesByErrorCode: Array.from(errorCodeCounts.values()).sort(
        (a, b) => b.count - a.count,
      ),
    },
    normalizedRestaurants,
    validations,
  };
}
