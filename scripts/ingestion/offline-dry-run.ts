import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  evaluateRestaurantDataQuality,
  EXTERNAL_SOURCE_FOODY,
} from '../../libs/shared/src/ingestion';
import type {
  DataQualityReport,
  IngestionValidationIssue,
  NormalizedRestaurantCandidate,
} from '../../libs/shared/src/ingestion';

export interface SourceBreakdown {
  source: string;
  rawRecords: number;
  validRecords: number;
  activeImportable: number;
  quarantined: number;
  rejected: number;
}

export interface OfflineDryRunResult {
  datasetLabel: string;
  source: string;
  batchId: string;
  mode: 'dry-run-offline';
  databaseConnected: false;
  checksumSha256: string;
  rawRecordCount: number;
  uniqueRestaurants: number;
  validRestaurants: number;
  activeImportableCount: number;
  quarantinedCount: number;
  rejectedCount: number;
  intraBatchDuplicates: number;
  crossSourcePossibleDuplicates: number;
  missingNames: number;
  missingAddresses: number;
  missingCoordinates: number;
  invalidCoordinates: number;
  missingPrices: number;
  missingRatings: number;
  ambiguousRatingScales: number;
  missingImages: number;
  inactiveOrDeletedCount: number;
  plannedInserts: number;
  plannedUpdates: number;
  plannedSkips: number;
  bySource: Record<string, SourceBreakdown>;
  validationErrors: IngestionValidationIssue[];
  warnings: IngestionValidationIssue[];
  dataQualityReport: DataQualityReport;
}

function resolveRecordSource(
  record: Record<string, unknown>,
  defaultSource: string,
): string {
  const prov = record._provenance;
  if (prov && typeof prov === 'object' && typeof (prov as Record<string, unknown>).source === 'string') {
    const s = ((prov as Record<string, unknown>).source as string).trim().toLowerCase();
    if (s) return s;
  }
  if (typeof record.externalSource === 'string' && record.externalSource.trim()) {
    return record.externalSource.trim().toLowerCase();
  }
  if (typeof record.source === 'string' && record.source.trim()) {
    return record.source.trim().toLowerCase();
  }
  return defaultSource;
}

function isValidWgs84Pair(lat: unknown, lon: unknown): boolean {
  const nLat = typeof lat === 'number' ? lat : Number(lat);
  const nLon = typeof lon === 'number' ? lon : Number(lon);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return false;
  if (nLat === 0 && nLon === 0) return false;
  return nLat >= -90 && nLat <= 90 && nLon >= -180 && nLon <= 180;
}

export function runOfflineDryRun(
  rawContent: string,
  datasetLabel: string,
  batchId = `offline_dryrun_${Date.now()}`,
  defaultSource: string = EXTERNAL_SOURCE_FOODY,
): OfflineDryRunResult {
  const parsedJson = JSON.parse(rawContent);
  const rawArray: Array<Record<string, unknown>> = Array.isArray(parsedJson)
    ? parsedJson
    : [parsedJson];

  // Count missing/invalid values directly from ALL raw records (not only validated candidates)
  let missingNames = 0;
  let missingAddresses = 0;
  let missingCoordinates = 0;
  let invalidCoordinates = 0;
  let missingPrices = 0;
  let missingRatings = 0;
  let missingImages = 0;
  let inactiveOrDeletedCount = 0;

  const recordsWithSource = rawArray.map((r) => {
    const recSource = resolveRecordSource(r, defaultSource);
    const rawName = r.Name ?? r.tenQuan;
    const rawAddr = r.Address ?? r.diaChi;
    const rawLat = r.Latitude ?? r.lat;
    const rawLon = r.Longtitude ?? r.lon;
    const rawPMin = r.PriceMin;
    const rawPMax = r.PriceMax;
    const rawGiaCa = r.giaCa;
    const rawRating = r.AvgRating ?? r.diemTrungBinh;
    const pic = r.PictureModel && typeof r.PictureModel === 'object' ? (r.PictureModel as Record<string, unknown>).ImageUrl : undefined;
    const rawImg = pic ?? r.avatarUrl;

    if (!rawName || (typeof rawName === 'string' && !rawName.trim())) missingNames++;
    if (!rawAddr || (typeof rawAddr === 'string' && !rawAddr.trim())) missingAddresses++;

    const hasLat = rawLat !== undefined && rawLat !== null && String(rawLat).trim() !== '';
    const hasLon = rawLon !== undefined && rawLon !== null && String(rawLon).trim() !== '';
    if (!hasLat || !hasLon) {
      missingCoordinates++;
    } else if (!isValidWgs84Pair(rawLat, rawLon)) {
      invalidCoordinates++;
    }

    const hasPositivePrice =
      (typeof rawPMin === 'number' && rawPMin > 0) ||
      (typeof rawPMax === 'number' && rawPMax > 0) ||
      (typeof rawGiaCa === 'string' && rawGiaCa.trim().length > 0);
    if (!hasPositivePrice) missingPrices++;

    const numRating = typeof rawRating === 'number' ? rawRating : Number(rawRating);
    if (rawRating === undefined || rawRating === null || !Number.isFinite(numRating) || numRating <= 0) {
      missingRatings++;
    }

    if (!rawImg || (typeof rawImg === 'string' && !rawImg.trim())) missingImages++;

    if (r.IsDelete === true || r.IsActive === false) {
      inactiveOrDeletedCount++;
    }

    return { record: r, source: recSource };
  });

  // Group and evaluate per source so ShopeeFood records are never evaluated as Foody
  const grouped = new Map<string, Array<Record<string, unknown>>>();
  for (const item of recordsWithSource) {
    const list = grouped.get(item.source) || [];
    list.push(item.record);
    grouped.set(item.source, list);
  }

  const allCandidates: Array<NormalizedRestaurantCandidate & { _sourceKey: string }> = [];
  const allErrors: IngestionValidationIssue[] = [];
  const allWarnings: IngestionValidationIssue[] = [];
  const bySource: Record<string, SourceBreakdown> = {};

  let totalRejected = 0;
  let totalIntraBatchDuplicates = 0;
  let lastReport: DataQualityReport | null = null;

  for (const [src, recs] of grouped.entries()) {
    const evalSource = src === 'foody' ? EXTERNAL_SOURCE_FOODY : src;
    const evaluation = evaluateRestaurantDataQuality({
      records: recs,
      source: evalSource,
      batchId: `${batchId}_${src}`,
    });

    lastReport = evaluation.report;
    allErrors.push(...evaluation.errors);
    allWarnings.push(...evaluation.warnings);
    totalRejected += evaluation.report.rejectedRecords;
    totalIntraBatchDuplicates += evaluation.report.duplicateCandidates.intraBatchCount;

    let srcActive = 0;
    let srcQuarantined = 0;
    for (const c of evaluation.validatedCandidates) {
      allCandidates.push({ ...c, _sourceKey: src });
      if (c.status === 'open' && !c.requiresManualReview) {
        srcActive++;
      } else {
        srcQuarantined++;
      }
    }

    bySource[src] = {
      source: src,
      rawRecords: recs.length,
      validRecords: evaluation.report.validRecords,
      activeImportable: srcActive,
      quarantined: srcQuarantined,
      rejected: evaluation.report.rejectedRecords,
    };
  }

  // Unique restaurants after deduplication
  const uniqueKeys = new Set<string>();
  const nameAddrSources = new Map<string, Set<string>>();
  let activeImportableCount = 0;
  let quarantinedCount = 0;
  let ambiguousRatingScales = 0;

  for (const c of allCandidates) {
    const uniqueKey = `${c.externalSource}::${c.externalSourceId}`;
    uniqueKeys.add(uniqueKey);

    if (c.ratingScale === 'ambiguous') ambiguousRatingScales++;
    if (c.status === 'open' && !c.requiresManualReview) {
      activeImportableCount++;
    } else {
      quarantinedCount++;
    }

    const nameAddrKey = `${c.tenQuan.trim().toLowerCase()}::${c.diaChi.trim().toLowerCase()}`;
    const srcSet = nameAddrSources.get(nameAddrKey) || new Set<string>();
    srcSet.add(c._sourceKey);
    nameAddrSources.set(nameAddrKey, srcSet);
  }

  // Cross-source duplicates ONLY when the same (name, address) appears across >= 2 distinct sources
  let crossSourcePossibleDuplicates = 0;
  for (const srcSet of nameAddrSources.values()) {
    if (srcSet.size > 1) {
      crossSourcePossibleDuplicates++;
    }
  }

  const checksumSha256 = crypto
    .createHash('sha256')
    .update(rawContent, 'utf8')
    .digest('hex');

  const fallbackReport: DataQualityReport = lastReport || {
    totalInputRecords: rawArray.length,
    validRecords: 0,
    rejectedRecords: totalRejected,
    warningRecords: allWarnings.length,
    infoRecords: 0,
    duplicateCandidates: {
      intraBatchCount: totalIntraBatchDuplicates,
      existingDbCandidateCount: 0,
      confirmedDuplicatesCount: 0,
      totalCandidateCount: totalIntraBatchDuplicates,
      note: 'Offline dry-run summary.',
      samples: [],
    },
    missingFieldCounts: {},
    invalidFieldCounts: {},
    issuesByErrorCode: [],
    rejectedSample: [],
    overallQualityStatus: 'PASSED',
  };

  return {
    datasetLabel,
    source: grouped.size === 1 ? Array.from(grouped.keys())[0] : 'combined',
    batchId,
    mode: 'dry-run-offline',
    databaseConnected: false,
    checksumSha256,
    rawRecordCount: rawArray.length,
    uniqueRestaurants: uniqueKeys.size,
    validRestaurants: allCandidates.length,
    activeImportableCount,
    quarantinedCount,
    rejectedCount: totalRejected,
    intraBatchDuplicates: totalIntraBatchDuplicates,
    crossSourcePossibleDuplicates,
    missingNames,
    missingAddresses,
    missingCoordinates,
    invalidCoordinates,
    missingPrices,
    missingRatings,
    ambiguousRatingScales,
    missingImages,
    inactiveOrDeletedCount,
    // Planned inserts MUST exclude inactive, deleted, and quarantined records
    plannedInserts: activeImportableCount,
    plannedUpdates: 0,
    plannedSkips: totalIntraBatchDuplicates + quarantinedCount,
    bySource,
    validationErrors: allErrors,
    warnings: allWarnings,
    dataQualityReport: fallbackReport,
  };
}

if (require.main === module) {
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const labelArg = process.argv.find((a) => a.startsWith('--label='));
  const sourceArg = process.argv.find((a) => a.startsWith('--source='));
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  if (!fileArg) {
    console.error(
      'Usage: ts-node scripts/ingestion/offline-dry-run.ts --file=<path> [--label=<name>] [--source=foody_shopeefood] [--out=<report.json>]',
    );
    process.exit(1);
  }
  const absFile = path.resolve(process.cwd(), fileArg.slice('--file='.length));
  const raw = fs.readFileSync(absFile, 'utf8');
  const report = runOfflineDryRun(
    raw,
    labelArg ? labelArg.slice('--label='.length) : path.basename(absFile),
    undefined,
    sourceArg ? sourceArg.slice('--source='.length) : EXTERNAL_SOURCE_FOODY,
  );
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (outArg) {
    const outPath = path.resolve(process.cwd(), outArg.slice('--out='.length));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, serialized, 'utf8');
  }
  console.log(serialized);
}
