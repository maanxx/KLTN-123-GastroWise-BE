import {
  DuplicateCandidateEntry,
  IngestionValidationIssue,
  NormalizedRestaurantCandidate,
} from './ingestion.types';
import type { DataQualityEvaluationResult } from './ingestion.data-quality';

/**
 * [M13.3] Per-record review decisions for the admin data-quality preview.
 *
 * Every input record gets exactly one decision:
 * - `rejected`: cannot be imported (normalizer error, or an exact repeat of an
 *   earlier record in the same batch).
 * - `review_required`: importable, but an admin must look first (quarantined
 *   upstream status, missing address/coordinates, invalid price, ambiguous
 *   rating, an exact match with an existing restaurant under a different
 *   source ID, or a suspected near-duplicate).
 * - `valid`: no blocking issue; may still carry optional-field warnings.
 *
 * Exact duplicates share an identifying key (source ID, slug, URL or
 * name+address). Suspected duplicates only look alike (similar name within
 * SUSPECTED_DUPLICATE_RADIUS_METERS, same phone, or same name+address after
 * removing Vietnamese accents) and are never merged automatically.
 */

export type RecordDecision = 'valid' | 'review_required' | 'rejected';
export type RecordPlannedAction = 'insert' | 'update' | 'skip';
export type DuplicateCertainty = 'exact' | 'suspected';
export type DuplicateScope = 'existing_db' | 'intra_batch';
export type DuplicateMatchKey =
  | 'external_id'
  | 'slug'
  | 'url'
  | 'name_address'
  | 'accent_insensitive_name_address'
  | 'same_phone'
  | 'similar_name_nearby';

export interface DuplicateMatch {
  certainty: DuplicateCertainty;
  scope: DuplicateScope;
  matchedBy: DuplicateMatchKey[];
  matchedDocId?: string;
  matchedRecordIndex?: number;
  matchedName?: string;
  matchedAddress?: string;
  matchedStatus?: string;
  distanceMeters?: number;
  nameSimilarity?: number;
}

export interface RecordFieldIssue {
  field: string;
  errorCode: string;
  severity: IngestionValidationIssue['severity'];
  reason: string;
}

export interface RecordReviewDecision {
  recordIndex: number;
  sourceId?: string;
  tenQuan?: string;
  diaChi?: string;
  decision: RecordDecision;
  plannedAction: RecordPlannedAction;
  reasons: string[];
  fieldIssues: RecordFieldIssue[];
  missingOptionalFields: string[];
  duplicateMatches: DuplicateMatch[];
}

export interface RecordDecisionSummary {
  valid: number;
  reviewRequired: number;
  rejected: number;
  exactDuplicates: number;
  suspectedDuplicates: number;
}

export interface ExistingRestaurantSnapshot {
  _id: unknown;
  externalSource?: unknown;
  externalSourceId?: unknown;
  slug?: unknown;
  urlGoc?: unknown;
  tenQuan?: unknown;
  diaChi?: unknown;
  location?: unknown;
  lat?: unknown;
  lon?: unknown;
  contactPhone?: unknown;
  status?: unknown;
}

export const SUSPECTED_DUPLICATE_RADIUS_METERS = 150;
export const SUSPECTED_NAME_SIMILARITY = 0.7;

/** Projection for the duplicate lookups the preview runs against MongoDB. */
export const DUPLICATE_LOOKUP_PROJECTION = {
  _id: 1,
  externalSource: 1,
  externalSourceId: 1,
  slug: 1,
  urlGoc: 1,
  tenQuan: 1,
  diaChi: 1,
  location: 1,
  lat: 1,
  lon: 1,
  contactPhone: 1,
  status: 1,
} as const;

/** Warning codes that make an otherwise valid record need admin review. */
export const REVIEW_REQUIRED_WARNING_CODES: ReadonlySet<string> = new Set([
  'MISSING_ADDRESS',
  'INCOMPLETE_ADDRESS',
  'INVALID_OR_MISSING_COORDINATES',
  'AMBIGUOUS_RATING_SCALE',
  'INVALID_PRICE_RANGE',
]);

const EARTH_RADIUS_METERS = 6371008.8;
const GRID_CELL_DEGREES = 0.002; // ~220 m, larger than the match radius

interface GeoPoint {
  lat: number;
  lon: number;
}

/** Lowercases, strips Vietnamese diacritics (đ -> d) and punctuation. */
export function foldVietnameseText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function bigrams(value: string): Map<string, number> {
  const compact = value.replace(/\s+/g, '');
  const grams = new Map<string, number>();
  for (let i = 0; i < compact.length - 1; i += 1) {
    const gram = compact.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

/** Sørensen–Dice similarity of accent-folded names, in [0, 1]. */
export function nameSimilarity(a: unknown, b: unknown): number {
  const fa = foldVietnameseText(a);
  const fb = foldVietnameseText(b);
  if (!fa || !fb) {
    return 0;
  }
  if (fa === fb) {
    return 1;
  }
  const ga = bigrams(fa);
  const gb = bigrams(fb);
  let total = 0;
  for (const count of ga.values()) total += count;
  for (const count of gb.values()) total += count;
  if (total === 0) {
    return 0;
  }
  let overlap = 0;
  for (const [gram, count] of ga) {
    overlap += Math.min(count, gb.get(gram) ?? 0);
  }
  return (2 * overlap) / total;
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isValidPoint(lat: unknown, lon: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0)
  );
}

function readPoint(doc: {
  location?: unknown;
  lat?: unknown;
  lon?: unknown;
}): GeoPoint | null {
  const loc = doc.location as { coordinates?: unknown } | null | undefined;
  if (loc && Array.isArray(loc.coordinates) && loc.coordinates.length >= 2) {
    const [lon, lat] = loc.coordinates as unknown[];
    if (isValidPoint(lat, lon)) {
      return { lat, lon: lon as number };
    }
  }
  if (isValidPoint(doc.lat, doc.lon)) {
    return { lat: doc.lat, lon: doc.lon as number };
  }
  return null;
}

/** Compares phones by their last 9 digits so +84/0 prefixes still match. */
function phoneKey(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const digits = value.replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : '';
}

function exactToken(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
    : '';
}

function urlToken(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().replace(/\/+$/, '').toLowerCase()
    : '';
}

function foldedNameAddressKey(name: unknown, address: unknown): string {
  const n = foldVietnameseText(name);
  const a = foldVietnameseText(address);
  return n && a ? `${n}::${a}` : '';
}

function gridKey(point: GeoPoint, dLat = 0, dLon = 0): string {
  return `${Math.floor(point.lat / GRID_CELL_DEGREES) + dLat}:${Math.floor(point.lon / GRID_CELL_DEGREES) + dLon}`;
}

interface Comparable {
  key: string;
  name: unknown;
  address: unknown;
  phone: string;
  foldedNameAddress: string;
  point: GeoPoint | null;
}

/** Bucketed index so near-duplicate checks stay roughly linear in input size. */
class SimilarityIndex<T extends Comparable> {
  private readonly byPhone = new Map<string, T[]>();
  private readonly byFolded = new Map<string, T[]>();
  private readonly byCell = new Map<string, T[]>();

  add(item: T): void {
    const push = (map: Map<string, T[]>, key: string) => {
      if (!key) return;
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    };
    push(this.byPhone, item.phone);
    push(this.byFolded, item.foldedNameAddress);
    if (item.point) push(this.byCell, gridKey(item.point));
  }

  /** Items that look like `subject`, keyed by item.key, with the reasons. */
  findSimilar(
    subject: Comparable,
  ): Map<
    string,
    {
      item: T;
      matchedBy: DuplicateMatchKey[];
      distance?: number;
      similarity?: number;
    }
  > {
    const hits = new Map<
      string,
      {
        item: T;
        matchedBy: DuplicateMatchKey[];
        distance?: number;
        similarity?: number;
      }
    >();
    const add = (
      item: T,
      reason: DuplicateMatchKey,
      distance?: number,
      similarity?: number,
    ) => {
      if (item.key === subject.key) return;
      const hit = hits.get(item.key) ?? { item, matchedBy: [] };
      if (!hit.matchedBy.includes(reason)) hit.matchedBy.push(reason);
      if (distance !== undefined) hit.distance = distance;
      if (similarity !== undefined) hit.similarity = similarity;
      hits.set(item.key, hit);
    };

    for (const item of this.byFolded.get(subject.foldedNameAddress) ?? []) {
      add(item, 'accent_insensitive_name_address');
    }
    for (const item of this.byPhone.get(subject.phone) ?? []) {
      add(item, 'same_phone');
    }
    if (subject.point) {
      for (let dLat = -1; dLat <= 1; dLat += 1) {
        for (let dLon = -1; dLon <= 1; dLon += 1) {
          for (const item of this.byCell.get(
            gridKey(subject.point, dLat, dLon),
          ) ?? []) {
            if (!item.point) continue;
            const distance = haversineMeters(subject.point, item.point);
            if (distance > SUSPECTED_DUPLICATE_RADIUS_METERS) continue;
            const similarity = nameSimilarity(subject.name, item.name);
            if (similarity >= SUSPECTED_NAME_SIMILARITY) {
              add(
                item,
                'similar_name_nearby',
                Math.round(distance),
                Number(similarity.toFixed(2)),
              );
            }
          }
        }
      }
    }
    return hits;
  }
}

function toComparable(
  key: string,
  name: unknown,
  address: unknown,
  phone: unknown,
  pointSource: { location?: unknown; lat?: unknown; lon?: unknown },
): Comparable {
  return {
    key,
    name,
    address,
    phone: phoneKey(phone),
    foldedNameAddress: foldedNameAddressKey(name, address),
    point: readPoint(pointSource),
  };
}

interface ExistingComparable extends Comparable {
  doc: ExistingRestaurantSnapshot;
}

interface CandidateComparable extends Comparable {
  candidate: NormalizedRestaurantCandidate;
}

function exactExistingMatches(
  cand: NormalizedRestaurantCandidate,
  docs: readonly ExistingRestaurantSnapshot[],
  batchSource: string,
): DuplicateMatch[] {
  const tier1 = `${cand.externalSource}::${cand.externalSourceId}`;
  const slug = exactToken(cand.slug);
  const url = urlToken(cand.urlGoc);
  const nameAddr =
    cand.tenQuan && cand.diaChi
      ? `${exactToken(cand.tenQuan)}::${exactToken(cand.diaChi)}`
      : '';
  const matches: DuplicateMatch[] = [];
  for (const doc of docs) {
    const matchedBy: DuplicateMatchKey[] = [];
    const docSource =
      typeof doc.externalSource === 'string' && doc.externalSource
        ? doc.externalSource
        : batchSource;
    const docSourceId =
      typeof doc.externalSourceId === 'string'
        ? doc.externalSourceId.trim()
        : '';
    if (docSourceId && `${docSource}::${docSourceId}` === tier1) {
      matchedBy.push('external_id');
    }
    if (slug && exactToken(doc.slug) === slug) matchedBy.push('slug');
    if (url && urlToken(doc.urlGoc) === url) matchedBy.push('url');
    const docNameAddr =
      exactToken(doc.tenQuan) && exactToken(doc.diaChi)
        ? `${exactToken(doc.tenQuan)}::${exactToken(doc.diaChi)}`
        : '';
    if (nameAddr && docNameAddr === nameAddr) matchedBy.push('name_address');
    if (matchedBy.length > 0) {
      matches.push({
        certainty: 'exact',
        scope: 'existing_db',
        matchedBy,
        matchedDocId: String(doc._id),
        matchedName: typeof doc.tenQuan === 'string' ? doc.tenQuan : undefined,
        matchedAddress: typeof doc.diaChi === 'string' ? doc.diaChi : undefined,
        matchedStatus: typeof doc.status === 'string' ? doc.status : undefined,
      });
    }
  }
  return matches;
}

function missingOptionalFields(cand: NormalizedRestaurantCandidate): string[] {
  const missing: string[] = [];
  if (!cand.giaCa) missing.push('price');
  if (!cand.avatarUrl) missing.push('image');
  if (!cand.gioMoCua) missing.push('openingHours');
  if (!cand.tags) missing.push('tags');
  if (cand.diemTrungBinh === undefined) missing.push('rating');
  if (!cand.contactPhone) missing.push('phone');
  return missing;
}

function toFieldIssue(issue: IngestionValidationIssue): RecordFieldIssue {
  return {
    field: issue.field,
    errorCode: issue.errorCode,
    severity: issue.severity,
    reason: issue.reason,
  };
}

function readPreviewText(
  preview: Record<string, unknown> | undefined,
  keys: string[],
): string | undefined {
  if (!preview) return undefined;
  for (const key of keys) {
    const value = preview[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

export interface BuildRecordReviewDecisionsResult {
  decisions: RecordReviewDecision[];
  summary: RecordDecisionSummary;
  /** Entries to merge into the data-quality report's duplicate block. */
  duplicateEntries: DuplicateCandidateEntry[];
}

export function buildRecordReviewDecisions(params: {
  evaluation: DataQualityEvaluationResult;
  existingDocs: readonly ExistingRestaurantSnapshot[];
}): BuildRecordReviewDecisionsResult {
  const { evaluation } = params;
  const totalRecords = evaluation.report.totalInputRecords;

  const issuesByRecord = new Map<number, IngestionValidationIssue[]>();
  for (const issue of [
    ...evaluation.errors,
    ...evaluation.warnings,
    ...evaluation.infos,
  ]) {
    const list = issuesByRecord.get(issue.recordIndex);
    if (list) list.push(issue);
    else issuesByRecord.set(issue.recordIndex, [issue]);
  }
  const intraDupByRecord = new Map<number, DuplicateCandidateEntry>();
  for (const dup of evaluation.duplicateCandidates) {
    intraDupByRecord.set(dup.recordIndex, dup);
  }
  const rejectedPreviewByRecord = new Map(
    evaluation.rejectedRecords.map((r) => [r.recordIndex, r.rawPreview]),
  );
  const candidateByRecord = new Map(
    evaluation.validatedCandidates.map((c) => [c.recordIndex, c]),
  );

  // Existing-DB index for suspected matches.
  const existingIndex = new SimilarityIndex<ExistingComparable>();
  for (const doc of params.existingDocs) {
    existingIndex.add({
      ...toComparable(
        `db:${String(doc._id)}`,
        doc.tenQuan,
        doc.diaChi,
        doc.contactPhone,
        doc,
      ),
      doc,
    });
  }

  // Intra-batch index, filled in record order so later records point at earlier ones.
  const batchIndex = new SimilarityIndex<CandidateComparable>();

  const decisions: RecordReviewDecision[] = [];
  const duplicateEntries: DuplicateCandidateEntry[] = [];
  const summary: RecordDecisionSummary = {
    valid: 0,
    reviewRequired: 0,
    rejected: 0,
    exactDuplicates: 0,
    suspectedDuplicates: 0,
  };

  for (let recordIndex = 0; recordIndex < totalRecords; recordIndex += 1) {
    const issues = issuesByRecord.get(recordIndex) ?? [];
    const cand = candidateByRecord.get(recordIndex);

    if (!cand) {
      const intraDup = intraDupByRecord.get(recordIndex);
      const preview = rejectedPreviewByRecord.get(recordIndex);
      const errorCodes = issues
        .filter((i) => i.severity === 'error')
        .map((i) => i.errorCode);
      const decision: RecordReviewDecision = {
        recordIndex,
        sourceId: intraDup?.externalSourceId ?? issues[0]?.sourceId,
        tenQuan:
          intraDup?.tenQuan ??
          readPreviewText(preview, ['Name', 'tenQuan', 'name']),
        diaChi: readPreviewText(preview, ['Address', 'diaChi', 'address']),
        decision: 'rejected',
        plannedAction: 'skip',
        reasons: intraDup
          ? ['DUPLICATE_IN_BATCH']
          : errorCodes.length > 0
            ? Array.from(new Set(errorCodes))
            : ['INVALID_RECORD'],
        fieldIssues: issues.map(toFieldIssue),
        missingOptionalFields: [],
        duplicateMatches: intraDup
          ? [
              {
                certainty: 'exact',
                scope: 'intra_batch',
                matchedBy: [intraDup.matchedKey ?? 'external_id'],
                matchedRecordIndex: intraDup.matchedRecordIndex,
                matchedName:
                  intraDup.matchedRecordIndex !== undefined
                    ? candidateByRecord.get(intraDup.matchedRecordIndex)
                        ?.tenQuan
                    : undefined,
              },
            ]
          : [],
      };
      if (intraDup) summary.exactDuplicates += 1;
      summary.rejected += 1;
      decisions.push(decision);
      continue;
    }

    const reasons = new Set<string>();
    const duplicateMatches: DuplicateMatch[] = [];

    if (cand.requiresManualReview) {
      reasons.add(cand.quarantineReason || 'UPSTREAM_STATUS_REVIEW');
    }
    for (const issue of issues) {
      if (REVIEW_REQUIRED_WARNING_CODES.has(issue.errorCode)) {
        reasons.add(issue.errorCode);
      }
    }

    const exactMatches = exactExistingMatches(
      cand,
      params.existingDocs,
      evaluation.source,
    );
    duplicateMatches.push(...exactMatches);
    const sameSourceRecord = exactMatches.some((m) =>
      m.matchedBy.includes('external_id'),
    );
    if (exactMatches.length > 0 && !sameSourceRecord) {
      reasons.add('EXACT_DUPLICATE_EXISTING');
    }
    for (const match of exactMatches) {
      duplicateEntries.push({
        recordIndex,
        externalSource: cand.externalSource,
        externalSourceId: cand.externalSourceId,
        tenQuan: cand.tenQuan,
        matchType: 'existing_db_candidate',
        matchedDocId: match.matchedDocId,
      });
    }

    const comparable: CandidateComparable = {
      ...toComparable(
        `rec:${recordIndex}`,
        cand.tenQuan,
        cand.diaChi,
        cand.contactPhone,
        cand,
      ),
      candidate: cand,
    };

    const exactDocIds = new Set(exactMatches.map((m) => m.matchedDocId));
    for (const hit of existingIndex.findSimilar(comparable).values()) {
      const docId = String(hit.item.doc._id);
      if (exactDocIds.has(docId)) continue;
      duplicateMatches.push({
        certainty: 'suspected',
        scope: 'existing_db',
        matchedBy: hit.matchedBy,
        matchedDocId: docId,
        matchedName:
          typeof hit.item.doc.tenQuan === 'string'
            ? hit.item.doc.tenQuan
            : undefined,
        matchedAddress:
          typeof hit.item.doc.diaChi === 'string'
            ? hit.item.doc.diaChi
            : undefined,
        matchedStatus:
          typeof hit.item.doc.status === 'string'
            ? hit.item.doc.status
            : undefined,
        distanceMeters: hit.distance,
        nameSimilarity: hit.similarity,
      });
      duplicateEntries.push({
        recordIndex,
        externalSource: cand.externalSource,
        externalSourceId: cand.externalSourceId,
        tenQuan: cand.tenQuan,
        matchType: 'suspected_db_candidate',
        matchedDocId: docId,
      });
    }

    for (const hit of batchIndex.findSimilar(comparable).values()) {
      const other = hit.item.candidate;
      duplicateMatches.push({
        certainty: 'suspected',
        scope: 'intra_batch',
        matchedBy: hit.matchedBy,
        matchedRecordIndex: other.recordIndex,
        matchedName: other.tenQuan,
        matchedAddress: other.diaChi,
        distanceMeters: hit.distance,
        nameSimilarity: hit.similarity,
      });
      duplicateEntries.push({
        recordIndex,
        externalSource: cand.externalSource,
        externalSourceId: cand.externalSourceId,
        tenQuan: cand.tenQuan,
        matchType: 'suspected_intra_batch',
        matchedRecordIndex: other.recordIndex,
      });
    }
    batchIndex.add(comparable);

    const hasSuspected = duplicateMatches.some(
      (m) => m.certainty === 'suspected',
    );
    if (hasSuspected) {
      reasons.add('SUSPECTED_DUPLICATE');
      summary.suspectedDuplicates += 1;
    }
    if (exactMatches.length > 0) {
      summary.exactDuplicates += 1;
    }

    const decision: RecordDecision =
      reasons.size > 0 ? 'review_required' : 'valid';
    if (decision === 'valid') summary.valid += 1;
    else summary.reviewRequired += 1;

    decisions.push({
      recordIndex,
      sourceId: cand.externalSourceId,
      tenQuan: cand.tenQuan,
      diaChi: cand.diaChi,
      decision,
      plannedAction: exactMatches.length > 0 ? 'update' : 'insert',
      reasons: Array.from(reasons),
      fieldIssues: issues.map(toFieldIssue),
      missingOptionalFields: missingOptionalFields(cand),
      duplicateMatches,
    });
  }

  return { decisions, summary, duplicateEntries };
}
