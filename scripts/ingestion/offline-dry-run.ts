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
} from '../../libs/shared/src/ingestion';

export interface OfflineDryRunResult {
  datasetLabel: string;
  batchId: string;
  mode: 'dry-run-offline';
  databaseConnected: false;
  checksumSha256: string;
  rawRecordCount: number;
  uniqueRestaurants: number;
  validRestaurants: number;
  rejectedCount: number;
  intraBatchDuplicates: number;
  crossSourcePossibleDuplicates: number;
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
  validationErrors: IngestionValidationIssue[];
  warnings: IngestionValidationIssue[];
  dataQualityReport: DataQualityReport;
}

export function runOfflineDryRun(
  rawContent: string,
  datasetLabel: string,
  batchId = `offline_dryrun_${Date.now()}`,
): OfflineDryRunResult {
  const evaluation = evaluateRestaurantDataQuality({
    rawContent,
    format: 'json',
    source: EXTERNAL_SOURCE_FOODY,
    batchId,
  });

  const parsedJson = JSON.parse(rawContent);
  const rawArray: Array<Record<string, unknown>> = Array.isArray(parsedJson)
    ? parsedJson
    : [parsedJson];

  let missingAddresses = 0;
  let missingCoordinates = 0;
  let invalidCoordinates = 0;
  let missingPrices = 0;
  let missingRatings = 0;
  let ambiguousRatingScales = 0;
  let missingImages = 0;
  let inactiveOrDeletedCount = 0;

  for (const p of rawArray) {
    if (p.IsDelete === true || p.IsActive === false || p.RestaurantStatus === 3) {
      inactiveOrDeletedCount++;
    }
  }

  const nameAddrSeen = new Set<string>();
  let crossSourcePossibleDuplicates = 0;

  for (const c of evaluation.validatedCandidates) {
    if (!c.diaChi) missingAddresses++;
    if (!c.avatarUrl) missingImages++;
    if (!c.giaCa) missingPrices++;
    if ((c.rawRating ?? 0) === 0) missingRatings++;
    if (c.ratingScale === 'ambiguous') ambiguousRatingScales++;
    if (!c.coordsValid) {
      const rawMatch = rawArray[c.recordIndex];
      const hasRawLatLon =
        rawMatch &&
        rawMatch.Latitude !== undefined &&
        rawMatch.Latitude !== null &&
        rawMatch.Longtitude !== undefined &&
        rawMatch.Longtitude !== null;
      if (hasRawLatLon) invalidCoordinates++;
      else missingCoordinates++;
    }

    const key = `${c.tenQuan.trim().toLowerCase()}::${c.diaChi.trim().toLowerCase()}`;
    if (nameAddrSeen.has(key)) crossSourcePossibleDuplicates++;
    nameAddrSeen.add(key);
  }

  const checksumSha256 = crypto
    .createHash('sha256')
    .update(rawContent, 'utf8')
    .digest('hex');

  const intraBatchDuplicates =
    evaluation.report.duplicateCandidates.intraBatchCount;

  return {
    datasetLabel,
    batchId,
    mode: 'dry-run-offline',
    databaseConnected: false,
    checksumSha256,
    rawRecordCount: evaluation.report.totalInputRecords,
    uniqueRestaurants: evaluation.validatedCandidates.length,
    validRestaurants: evaluation.report.validRecords,
    rejectedCount: evaluation.report.rejectedRecords,
    intraBatchDuplicates,
    crossSourcePossibleDuplicates,
    missingAddresses,
    missingCoordinates,
    invalidCoordinates,
    missingPrices,
    missingRatings,
    ambiguousRatingScales,
    missingImages,
    inactiveOrDeletedCount,
    plannedInserts: evaluation.validatedCandidates.length,
    plannedUpdates: 0,
    plannedSkips: intraBatchDuplicates,
    validationErrors: evaluation.errors,
    warnings: evaluation.warnings,
    dataQualityReport: evaluation.report,
  };
}

if (require.main === module) {
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const labelArg = process.argv.find((a) => a.startsWith('--label='));
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  if (!fileArg) {
    console.error(
      'Usage: ts-node scripts/ingestion/offline-dry-run.ts --file=<path> [--label=<name>] [--out=<report.json>]',
    );
    process.exit(1);
  }
  const absFile = path.resolve(process.cwd(), fileArg.slice('--file='.length));
  const raw = fs.readFileSync(absFile, 'utf8');
  const report = runOfflineDryRun(
    raw,
    labelArg ? labelArg.slice('--label='.length) : path.basename(absFile),
  );
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (outArg) {
    const outPath = path.resolve(process.cwd(), outArg.slice('--out='.length));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, serialized, 'utf8');
  }
  console.log(serialized);
}
