import { redactSensitiveString } from '../migrations/migration.types';
import {
  EXTERNAL_SOURCE_FOODY,
  IngestionValidationError,
} from './ingestion.types';

export const EXPECTED_CLUSTER01_BATCH_ID =
  'cluster01-restaurants-local-20261203' as const;
export const EXPECTED_CLUSTER01_RECORD_COUNT = 178 as const;
export const ALLOWED_ATLAS_COLLECTION = 'restaurants' as const;

const FORBIDDEN_LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  'mongo',
  'mongo-test',
  'gastrowise-mongo-test',
]);

const FORBIDDEN_ATLAS_DB_NAMES = new Set([
  'gastro_core_test',
  'gastrowise',
  'gastro_planning',
  'gastro_planning_test',
  'gastro_planning_staging',
  'admin',
  'local',
  'config',
  'test',
]);

export interface ValidatedAtlasTarget {
  uri: string;
  redactedUri: string;
  hosts: string[];
  primaryHost: string;
  dbName: string;
  collectionName: typeof ALLOWED_ATLAS_COLLECTION;
}

export interface SourceValidationResult {
  validRecords: Array<Record<string, unknown>>;
  rejectedRecords: Array<{
    externalSourceId?: string;
    reasonCode: string;
    reason: string;
  }>;
  quarantinedCount: number;
  duplicateIds: string[];
}

export interface AtlasTransferPlanSummary {
  mode: 'atlas_read_only_dry_run' | 'local_only_validation';
  atlasVerificationPerformed: boolean;
  atlasWritesExecuted: false;
  unresolvedTargetConfig: string[];
  targetClusterHost: string | null;
  targetDbName: string | null;
  targetCollection: typeof ALLOWED_ATLAS_COLLECTION;
  sourceBatchId: string;
  sourceRecordCount: number;
  targetExistingRecordCount: number | null;
  plannedInserts: number;
  plannedUpdates: number;
  unchangedRecords: number;
  conflictCount: number;
  rejectedRecords: number;
  quarantinedRecords: number;
  conflicts: Array<{
    externalSourceId: string;
    reasonCode: string;
    reason: string;
  }>;
}

export interface FutureApplyGateInput {
  applyFlag: boolean;
  confirmedClusterHost?: string;
  confirmedDbName?: string;
  backupVerified: boolean;
  backupArchivePath?: string;
  backupSha256?: string;
  dryRunPassed: boolean;
  projectOwnerApprovalRef?: string;
}

function extractHostsAndCredsFromMongoUri(uri: string): {
  hosts: string[];
  hasCredentials: boolean;
  uriDbName: string;
} {
  const isSrv = uri.startsWith('mongodb+srv://');
  const isStd = uri.startsWith('mongodb://');
  if (!isSrv && !isStd) {
    throw new IngestionValidationError(
      `Invalid Atlas URI scheme (${redactSensitiveString(uri)}). Expected mongodb+srv:// or mongodb://.`,
    );
  }

  const remainder = uri.slice(
    isSrv ? 'mongodb+srv://'.length : 'mongodb://'.length,
  );
  const slashIdx = remainder.indexOf('/');
  const authority = slashIdx === -1 ? remainder : remainder.slice(0, slashIdx);
  const atIdx = authority.lastIndexOf('@');

  if (atIdx <= 0) {
    throw new IngestionValidationError(
      `Atlas URI (${redactSensitiveString(uri)}) is missing username/password credentials.`,
    );
  }

  const creds = authority.slice(0, atIdx);
  if (!creds.includes(':') || creds.endsWith(':') || creds.startsWith(':')) {
    throw new IngestionValidationError(
      `Atlas URI (${redactSensitiveString(uri)}) has incomplete credentials.`,
    );
  }

  const hostSection = authority.slice(atIdx + 1);
  const hosts = hostSection
    .split(',')
    .map((h) => h.trim().toLowerCase().split(':')[0])
    .filter((h) => h.length > 0);

  if (hosts.length === 0) {
    throw new IngestionValidationError(
      `Atlas URI (${redactSensitiveString(uri)}) is missing target host.`,
    );
  }

  let uriDbName = '';
  if (slashIdx !== -1) {
    const afterSlash = remainder.slice(slashIdx + 1);
    const qIdx = afterSlash.indexOf('?');
    uriDbName = (qIdx === -1 ? afterSlash : afterSlash.slice(0, qIdx)).trim();
  }

  return { hosts, hasCredentials: true, uriDbName };
}

export function validateAtlasTransferTarget(
  env: Record<string, string | undefined>,
): ValidatedAtlasTarget {
  const uri = (env.ATLAS_TRANSFER_TARGET_URI || '').trim();
  if (!uri) {
    throw new IngestionValidationError(
      'Missing ATLAS_TRANSFER_TARGET_URI environment variable.',
    );
  }

  const allowedHostsRaw = (env.ATLAS_TRANSFER_ALLOWED_HOSTS || '').trim();
  if (!allowedHostsRaw) {
    throw new IngestionValidationError(
      'Missing ATLAS_TRANSFER_ALLOWED_HOSTS allowlist environment variable.',
    );
  }
  const allowedHosts = new Set(
    allowedHostsRaw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length > 0),
  );
  if (allowedHosts.size === 0) {
    throw new IngestionValidationError(
      'ATLAS_TRANSFER_ALLOWED_HOSTS allowlist is empty.',
    );
  }

  const targetDb = (env.ATLAS_TRANSFER_TARGET_DB || '').trim();
  if (!targetDb) {
    throw new IngestionValidationError(
      'Missing ATLAS_TRANSFER_TARGET_DB environment variable.',
    );
  }

  const { hosts, uriDbName } = extractHostsAndCredsFromMongoUri(uri);

  for (const host of hosts) {
    if (FORBIDDEN_LOCAL_HOSTS.has(host)) {
      throw new IngestionValidationError(
        `Refusing local/test host "${host}" for Atlas transfer.`,
      );
    }
    if (!allowedHosts.has(host)) {
      throw new IngestionValidationError(
        `Refusing unapproved Atlas host "${host}": not in ATLAS_TRANSFER_ALLOWED_HOSTS.`,
      );
    }
  }

  if (FORBIDDEN_ATLAS_DB_NAMES.has(targetDb.toLowerCase())) {
    throw new IngestionValidationError(
      `Refusing forbidden target database "${targetDb}" for Atlas transfer.`,
    );
  }

  const allowProductionDb = env.ATLAS_TRANSFER_ALLOW_PRODUCTION_DB === 'true';
  if (targetDb === 'gastro_core' && !allowProductionDb) {
    throw new IngestionValidationError(
      'Refusing production database "gastro_core" without explicit ATLAS_TRANSFER_ALLOW_PRODUCTION_DB=true.',
    );
  }

  if (targetDb !== 'gastro_core_staging' && targetDb !== 'gastro_core') {
    throw new IngestionValidationError(
      `Refusing unknown target database "${targetDb}": expected gastro_core_staging (or gastro_core with explicit approval).`,
    );
  }

  if (uriDbName && uriDbName !== targetDb) {
    throw new IngestionValidationError(
      `Atlas URI database "${uriDbName}" mismatches ATLAS_TRANSFER_TARGET_DB "${targetDb}".`,
    );
  }

  return {
    uri,
    redactedUri: redactSensitiveString(uri),
    hosts,
    primaryHost: hosts[0],
    dbName: targetDb,
    collectionName: ALLOWED_ATLAS_COLLECTION,
  };
}

export function validateLocalCluster01SourceRecords(
  records: Array<Record<string, unknown>>,
  expectedBatchId: string = EXPECTED_CLUSTER01_BATCH_ID,
): SourceValidationResult {
  const validRecords: Array<Record<string, unknown>> = [];
  const rejectedRecords: SourceValidationResult['rejectedRecords'] = [];
  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];
  let quarantinedCount = 0;

  for (const doc of records) {
    const extId =
      typeof doc.externalSourceId === 'string'
        ? doc.externalSourceId.trim()
        : '';
    const extSource =
      typeof doc.externalSource === 'string' ? doc.externalSource.trim() : '';

    if (extSource !== EXTERNAL_SOURCE_FOODY || !extId) {
      rejectedRecords.push({
        externalSourceId: extId || undefined,
        reasonCode: 'INVALID_EXTERNAL_IDENTITY',
        reason: 'Missing or invalid externalSource/externalSourceId.',
      });
      continue;
    }

    if (seenIds.has(extId)) {
      duplicateIds.push(extId);
      rejectedRecords.push({
        externalSourceId: extId,
        reasonCode: 'DUPLICATE_SOURCE_EXTERNAL_ID',
        reason: `Duplicate externalSourceId "${extId}" in source dataset.`,
      });
      continue;
    }
    seenIds.add(extId);

    if (doc.ingestionBatchId !== expectedBatchId) {
      rejectedRecords.push({
        externalSourceId: extId,
        reasonCode: 'UNEXPECTED_BATCH_ID',
        reason: `Expected batch "${expectedBatchId}", got "${String(doc.ingestionBatchId)}".`,
      });
      continue;
    }

    if (
      doc.status !== 'closed' ||
      doc.requiresManualReview !== true ||
      doc.quarantineReason !== 'MISSING_UPSTREAM_STATUS'
    ) {
      rejectedRecords.push({
        externalSourceId: extId,
        reasonCode: 'QUARANTINE_INVARIANT_VIOLATION',
        reason:
          'Record must retain closed status and MISSING_UPSTREAM_STATUS quarantine metadata.',
      });
      continue;
    }

    if (
      doc.reviewsCount !== 0 ||
      doc.isVerified !== false ||
      doc.isFeatured !== false
    ) {
      rejectedRecords.push({
        externalSourceId: extId,
        reasonCode: 'OWNERSHIP_OR_REVIEW_INVARIANT_VIOLATION',
        reason:
          'Native reviewsCount must be 0 and isVerified/isFeatured must be false.',
      });
      continue;
    }

    quarantinedCount++;
    validRecords.push(doc);
  }

  return {
    validRecords,
    rejectedRecords,
    quarantinedCount,
    duplicateIds,
  };
}

const COMPARABLE_IMPORT_FIELDS = [
  'tenQuan',
  'diaChi',
  'cityId',
  'lat',
  'lon',
  'diemTrungBinh',
  'rawRating',
  'ratingScale',
  '_ratingNormalized',
  'importedRating',
  'importedRawRating',
  'importedRatingScale',
  'ratingSource',
  'foodyReviewsCount',
  'giaCa',
  'gioMoCua',
  'tags',
  'avatarUrl',
  'urlGoc',
  'slug',
  'contactPhone',
  'status',
  'requiresManualReview',
  'quarantineReason',
] as const;

function stableFieldEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function planAtlasTransferDiff(params: {
  sourceRecords: Array<Record<string, unknown>>;
  targetDocs: Array<Record<string, unknown>> | null;
  targetClusterHost: string | null;
  targetDbName: string | null;
  unresolvedTargetConfig?: string[];
  expectedBatchId?: string;
}): AtlasTransferPlanSummary {
  const expectedBatchId = params.expectedBatchId ?? EXPECTED_CLUSTER01_BATCH_ID;
  const sourceAudit = validateLocalCluster01SourceRecords(
    params.sourceRecords,
    expectedBatchId,
  );

  if (params.targetDocs === null) {
    return {
      mode: 'local_only_validation',
      atlasVerificationPerformed: false,
      atlasWritesExecuted: false,
      unresolvedTargetConfig: params.unresolvedTargetConfig ?? [],
      targetClusterHost: params.targetClusterHost,
      targetDbName: params.targetDbName,
      targetCollection: ALLOWED_ATLAS_COLLECTION,
      sourceBatchId: expectedBatchId,
      sourceRecordCount: params.sourceRecords.length,
      targetExistingRecordCount: null,
      plannedInserts: sourceAudit.validRecords.length,
      plannedUpdates: 0,
      unchangedRecords: 0,
      conflictCount: sourceAudit.duplicateIds.length,
      rejectedRecords: sourceAudit.rejectedRecords.length,
      quarantinedRecords: sourceAudit.quarantinedCount,
      conflicts: sourceAudit.duplicateIds.map((id) => ({
        externalSourceId: id,
        reasonCode: 'DUPLICATE_SOURCE_EXTERNAL_ID',
        reason: `Duplicate externalSourceId "${id}" in source dataset.`,
      })),
    };
  }

  const targetByExternalKey = new Map<string, Record<string, unknown>>();
  const targetBySlug = new Map<string, Record<string, unknown>>();
  const duplicateTargetKeys = new Set<string>();

  for (const t of params.targetDocs) {
    const extKey =
      typeof t.externalSource === 'string' &&
      typeof t.externalSourceId === 'string'
        ? `${t.externalSource}:${t.externalSourceId}`
        : '';
    if (extKey) {
      if (targetByExternalKey.has(extKey)) {
        duplicateTargetKeys.add(extKey);
      } else {
        targetByExternalKey.set(extKey, t);
      }
    }
    if (typeof t.slug === 'string' && t.slug.trim()) {
      targetBySlug.set(t.slug.trim(), t);
    }
  }

  let plannedInserts = 0;
  let plannedUpdates = 0;
  let unchangedRecords = 0;
  const conflicts: AtlasTransferPlanSummary['conflicts'] = [];

  for (const src of sourceAudit.validRecords) {
    const extId = String(src.externalSourceId);
    const extKey = `${String(src.externalSource)}:${extId}`;

    if (duplicateTargetKeys.has(extKey)) {
      conflicts.push({
        externalSourceId: extId,
        reasonCode: 'TARGET_DUPLICATE_EXTERNAL_ID',
        reason: `Multiple target documents already share (${extKey}).`,
      });
      continue;
    }

    const existing = targetByExternalKey.get(extKey);
    if (!existing) {
      const slug = typeof src.slug === 'string' ? src.slug.trim() : '';
      const slugMatch = slug ? targetBySlug.get(slug) : undefined;
      if (slugMatch && slugMatch.externalSourceId !== extId) {
        const existingSlugId =
          typeof slugMatch.externalSourceId === 'string'
            ? slugMatch.externalSourceId
            : 'none';
        conflicts.push({
          externalSourceId: extId,
          reasonCode: 'TARGET_SLUG_COLLISION',
          reason: `Target already has slug "${slug}" with different externalSourceId (${existingSlugId}).`,
        });
        continue;
      }
      plannedInserts++;
      continue;
    }

    const changed = COMPARABLE_IMPORT_FIELDS.some(
      (field) => !stableFieldEqual(src[field], existing[field]),
    );
    if (changed) {
      plannedUpdates++;
    } else {
      unchangedRecords++;
    }
  }

  return {
    mode: 'atlas_read_only_dry_run',
    atlasVerificationPerformed: true,
    atlasWritesExecuted: false,
    unresolvedTargetConfig: [],
    targetClusterHost: params.targetClusterHost,
    targetDbName: params.targetDbName,
    targetCollection: ALLOWED_ATLAS_COLLECTION,
    sourceBatchId: expectedBatchId,
    sourceRecordCount: params.sourceRecords.length,
    targetExistingRecordCount: params.targetDocs.length,
    plannedInserts,
    plannedUpdates,
    unchangedRecords,
    conflictCount: conflicts.length + sourceAudit.duplicateIds.length,
    rejectedRecords: sourceAudit.rejectedRecords.length,
    quarantinedRecords: sourceAudit.quarantinedCount,
    conflicts,
  };
}

export function assertFutureApplyGate(
  gate: FutureApplyGateInput,
  target: ValidatedAtlasTarget,
): void {
  if (!gate.applyFlag) {
    throw new IngestionValidationError(
      'Future apply gate refused: explicit --apply flag is required.',
    );
  }
  if (
    gate.confirmedClusterHost !== target.primaryHost ||
    gate.confirmedDbName !== target.dbName
  ) {
    throw new IngestionValidationError(
      'Future apply gate refused: exact target cluster host and database confirmation required.',
    );
  }
  if (
    !gate.backupVerified ||
    !gate.backupArchivePath?.trim() ||
    !gate.backupSha256?.trim()
  ) {
    throw new IngestionValidationError(
      'Future apply gate refused: verified external backup archive and SHA-256 required.',
    );
  }
  if (!gate.dryRunPassed) {
    throw new IngestionValidationError(
      'Future apply gate refused: passing dry-run verification required.',
    );
  }
  if (!gate.projectOwnerApprovalRef?.trim()) {
    throw new IngestionValidationError(
      'Future apply gate refused: explicit project-owner approval reference required.',
    );
  }
}
