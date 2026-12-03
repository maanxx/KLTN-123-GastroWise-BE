import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import {
  EXTERNAL_SOURCE_FOODY,
  IngestionMode,
  IngestionValidationError,
  IngestionValidationIssue,
  NormalizedRestaurantCandidate,
  ParsedRawRecord,
  RecordNormalizationOutcome,
  runRestaurantIngestionPipeline,
  withIngestionDatabase,
} from '@shared/ingestion';
import type { Cluster01NormalizedRestaurant } from '../../libs/shared/src/ingestion/cluster01-restaurant.normalizer';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

interface ValidationJsonEntry {
  recordIndex: number;
  externalSourceId: string | null;
  classification: 'VALID' | 'WARNING' | 'REJECTED';
  errors: IngestionValidationIssue[];
  warnings: IngestionValidationIssue[];
}

interface NormalizationSummaryJson {
  sourceArchive: {
    filename: string;
    sha256: string;
    sourceCollection: string;
    extractedCount: number;
  };
  totalExtracted: number;
  validCount: number;
  warningCount: number;
  rejectedCount: number;
  duplicateCount: number;
  quarantinedCount: number;
}

export interface AuditedCluster01Dataset {
  archiveSha256: string;
  normalizedRawContent: string;
  candidates: Cluster01NormalizedRestaurant[];
  validationsByIndex: Map<number, ValidationJsonEntry>;
  summary: NormalizationSummaryJson;
}

export function auditCluster01NormalizedArtifacts(
  repoRoot: string = path.resolve(__dirname, '../..'),
): AuditedCluster01Dataset {
  const archivePath = path.join(repoRoot, 'temp/source/Cluster01.archive.gz');
  const normDir = path.join(repoRoot, '.temp/normalized/cluster01');
  const normalizedPath = path.join(normDir, 'restaurants.normalized.json');
  const validationPath = path.join(normDir, 'restaurants.validation.json');
  const summaryPath = path.join(normDir, 'normalization-summary.json');

  for (const requiredPath of [
    archivePath,
    normalizedPath,
    validationPath,
    summaryPath,
  ]) {
    if (!fs.existsSync(requiredPath)) {
      throw new IngestionValidationError(
        `Missing required M10.2.4 artifact: ${requiredPath}`,
      );
    }
  }

  const archiveSha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(archivePath))
    .digest('hex');

  const summary = JSON.parse(
    fs.readFileSync(summaryPath, 'utf8'),
  ) as NormalizationSummaryJson;
  if (summary.sourceArchive?.sha256 !== archiveSha256) {
    throw new IngestionValidationError(
      `Archive SHA-256 mismatch: expected ${summary.sourceArchive?.sha256}, actual ${archiveSha256}`,
    );
  }

  const normalizedRawContent = fs.readFileSync(normalizedPath, 'utf8');
  const candidates = JSON.parse(
    normalizedRawContent,
  ) as Cluster01NormalizedRestaurant[];
  const validations = JSON.parse(
    fs.readFileSync(validationPath, 'utf8'),
  ) as ValidationJsonEntry[];

  if (
    candidates.length !== 178 ||
    validations.length !== 178 ||
    summary.totalExtracted !== 178
  ) {
    throw new IngestionValidationError(
      `Expected 178 Cluster01 records, found candidates=${candidates.length}, validations=${validations.length}, summary=${summary.totalExtracted}`,
    );
  }

  if (
    summary.validCount + summary.warningCount + summary.rejectedCount !==
    178
  ) {
    throw new IngestionValidationError('Validation counts do not sum to 178.');
  }

  if (summary.quarantinedCount !== 178 || summary.rejectedCount !== 0) {
    throw new IngestionValidationError(
      `Expected 178 quarantined and 0 rejected, got quarantined=${summary.quarantinedCount}, rejected=${summary.rejectedCount}`,
    );
  }

  const seenIds = new Set<string>();
  for (const c of candidates) {
    if (c.externalSource !== EXTERNAL_SOURCE_FOODY || !c.externalSourceId) {
      throw new IngestionValidationError(
        `Invalid external identity at recordIndex=${c.recordIndex}`,
      );
    }
    if (seenIds.has(c.externalSourceId)) {
      throw new IngestionValidationError(
        `Duplicate externalSourceId "${c.externalSourceId}" detected during audit.`,
      );
    }
    seenIds.add(c.externalSourceId);

    if (c.status !== 'closed' || c.requiresManualReview !== true) {
      throw new IngestionValidationError(
        `Fail-closed status violation at externalSourceId=${c.externalSourceId}: status=${c.status}, requiresManualReview=${String(c.requiresManualReview)}`,
      );
    }
    if (c.reviewsCount !== 0) {
      throw new IngestionValidationError(
        `Native reviewsCount must be 0 for externalSourceId=${c.externalSourceId}`,
      );
    }
    if (c.ratingScale !== '10_point' || c._ratingNormalized !== true) {
      throw new IngestionValidationError(
        `Rating scale metadata missing at externalSourceId=${c.externalSourceId}`,
      );
    }
    if (c.isVerified !== false || c.isFeatured !== false) {
      throw new IngestionValidationError(
        `Admin badge leak at externalSourceId=${c.externalSourceId}`,
      );
    }
  }

  const validationsByIndex = new Map<number, ValidationJsonEntry>();
  for (const entry of validations) {
    validationsByIndex.set(entry.recordIndex, entry);
  }

  return {
    archiveSha256,
    normalizedRawContent,
    candidates,
    validationsByIndex,
    summary,
  };
}

export function adaptCluster01CandidateToOutcome(
  parsed: ParsedRawRecord,
  batchId: string,
  validationsByIndex: Map<number, ValidationJsonEntry>,
): RecordNormalizationOutcome {
  const rawCandidate =
    parsed.payload as unknown as Cluster01NormalizedRestaurant;
  const candidate: NormalizedRestaurantCandidate = {
    ...rawCandidate,
    recordIndex: parsed.recordIndex,
    ingestionBatchId: batchId,
  };

  const validation = validationsByIndex.get(
    rawCandidate.recordIndex ?? parsed.recordIndex,
  );
  const warnings = validation?.warnings ?? [];

  return {
    candidate,
    errors: [],
    warnings,
    infos: [],
    invalidOrMissingCoords: !candidate.coordsValid,
    ratingKind: (candidate.rawRating ?? 0) === 0 ? 'unrated_zero' : '10_point',
    missingTags: !candidate.tags,
    missingPrice: !candidate.giaCa,
    missingAddress: !candidate.diaChi,
  };
}

function parseArgs(argv: readonly string[]): {
  mode: IngestionMode;
  batchId: string;
  reportOutPath?: string;
} {
  let mode: IngestionMode = 'dry-run';
  let batchId = 'cluster01-restaurants-local-20261203';
  let reportOutPath: string | undefined;

  for (const arg of argv) {
    if (arg === '--apply') {
      mode = 'apply';
    } else if (arg === '--dry-run') {
      mode = 'dry-run';
    } else if (arg.startsWith('--batch-id=')) {
      batchId = arg.slice('--batch-id='.length).trim();
    } else if (arg.startsWith('--report-out=')) {
      reportOutPath = arg.slice('--report-out='.length).trim();
    }
  }

  return { mode, batchId, reportOutPath };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const audited = auditCluster01NormalizedArtifacts();

  const summary = await withIngestionDatabase(async (db, config) => {
    if (config.dbName !== 'gastro_core_test') {
      throw new IngestionValidationError(
        `Refusing Cluster01 import into "${config.dbName}": only gastro_core_test is permitted.`,
      );
    }

    return runRestaurantIngestionPipeline(db, {
      rawContent: audited.normalizedRawContent,
      format: 'json',
      source: EXTERNAL_SOURCE_FOODY,
      batchId: args.batchId,
      mode: args.mode,
      targetDb: config.dbName,
      targetUriRedacted: config.redactedUri,
      normalizeRecord: (parsed, resolvedBatchId) =>
        adaptCluster01CandidateToOutcome(
          parsed,
          resolvedBatchId,
          audited.validationsByIndex,
        ),
    });
  });

  const serialized = JSON.stringify(
    {
      archiveSha256: audited.archiveSha256,
      ...summary,
    },
    null,
    2,
  );

  if (args.reportOutPath) {
    const absOut = path.resolve(process.cwd(), args.reportOutPath);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, `${serialized}\n`, 'utf8');
  }

  console.log(serialized);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        component: 'Cluster01LocalImport',
        error: err instanceof Error ? err.name : 'Error',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  });
}
