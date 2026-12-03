import {
  ALLOWED_ATLAS_COLLECTION,
  assertFutureApplyGate,
  EXPECTED_CLUSTER01_BATCH_ID,
  planAtlasTransferDiff,
  validateAtlasTransferTarget,
  validateLocalCluster01SourceRecords,
} from './atlas-transfer';

describe('Atlas Transfer Preparation (M10.2.6)', () => {
  const validSourceRecord: Record<string, unknown> = {
    externalSource: 'foody_shopeefood',
    externalSourceId: '283796',
    tenQuan: 'Thành Đạt - Hủ Tíu Nam Vang - Cô Bắc',
    diaChi: '34 Cô Bắc, P. Cầu Ông Lãnh, Quận 1, TP. HCM',
    cityId: 'hcmc',
    lat: 10.7656472,
    lon: 106.6956664,
    diemTrungBinh: 3.2,
    rawRating: 6.44,
    ratingScale: '10_point',
    _ratingNormalized: true,
    importedRating: 3.2,
    importedRawRating: 6.44,
    importedRatingScale: '10_point',
    ratingSource: 'imported',
    foodyReviewsCount: 135,
    reviewsCount: 0,
    giaCa: '35.000đ - 50.000đ',
    gioMoCua: '00:01 - 04:30',
    tags: 'Món Việt, ĐỒ ĂN',
    avatarUrl: 'https://down-vn.img.susercontent.com/sample.jpg',
    urlGoc: 'https://www.foody.vn/ho-chi-minh/thanh-dat-hu-tiu-nam-vang-co-bac',
    slug: 'thanh-dat-hu-tiu-nam-vang-co-bac',
    contactPhone: '0904500560',
    status: 'closed',
    requiresManualReview: true,
    quarantineReason: 'MISSING_UPSTREAM_STATUS',
    isVerified: false,
    isFeatured: false,
    ingestionBatchId: EXPECTED_CLUSTER01_BATCH_ID,
  };

  it('rejects wrong Atlas host, local host, and host outside allowlist', () => {
    expect(() =>
      validateAtlasTransferTarget({
        ATLAS_TRANSFER_TARGET_URI:
          'mongodb+srv://user:pass@evil-cluster.mongodb.net/gastro_core_staging',
        ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
        ATLAS_TRANSFER_TARGET_DB: 'gastro_core_staging',
      }),
    ).toThrow(/unapproved Atlas host/);

    expect(() =>
      validateAtlasTransferTarget({
        ATLAS_TRANSFER_TARGET_URI:
          'mongodb://user:pass@localhost:27017/gastro_core_staging',
        ATLAS_TRANSFER_ALLOWED_HOSTS: 'localhost',
        ATLAS_TRANSFER_TARGET_DB: 'gastro_core_staging',
      }),
    ).toThrow(/Refusing local\/test host/);
  });

  it('rejects wrong database names including gastro_core_test, gastrowise, and unapproved production gastro_core', () => {
    expect(() =>
      validateAtlasTransferTarget({
        ATLAS_TRANSFER_TARGET_URI:
          'mongodb+srv://user:pass@cluster01.abcde.mongodb.net/gastro_core_test',
        ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
        ATLAS_TRANSFER_TARGET_DB: 'gastro_core_test',
      }),
    ).toThrow(/forbidden target database/);

    expect(() =>
      validateAtlasTransferTarget({
        ATLAS_TRANSFER_TARGET_URI:
          'mongodb+srv://user:pass@cluster01.abcde.mongodb.net/gastrowise',
        ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
        ATLAS_TRANSFER_TARGET_DB: 'gastrowise',
      }),
    ).toThrow(/forbidden target database/);

    expect(() =>
      validateAtlasTransferTarget({
        ATLAS_TRANSFER_TARGET_URI:
          'mongodb+srv://user:pass@cluster01.abcde.mongodb.net/gastro_core',
        ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
        ATLAS_TRANSFER_TARGET_DB: 'gastro_core',
      }),
    ).toThrow(/without explicit ATLAS_TRANSFER_ALLOW_PRODUCTION_DB=true/);
  });

  it('rejects missing credentials or missing env vars and redacts credentials on valid target', () => {
    expect(() =>
      validateAtlasTransferTarget({
        ATLAS_TRANSFER_TARGET_URI:
          'mongodb+srv://cluster01.abcde.mongodb.net/gastro_core_staging',
        ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
        ATLAS_TRANSFER_TARGET_DB: 'gastro_core_staging',
      }),
    ).toThrow(/missing username\/password credentials/);

    expect(() => validateAtlasTransferTarget({})).toThrow(
      /Missing ATLAS_TRANSFER_TARGET_URI/,
    );

    const validated = validateAtlasTransferTarget({
      ATLAS_TRANSFER_TARGET_URI:
        'mongodb+srv://atlasUser:SuperSecret99@cluster01.abcde.mongodb.net/gastro_core_staging',
      ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
      ATLAS_TRANSFER_TARGET_DB: 'gastro_core_staging',
    });
    expect(validated.primaryHost).toBe('cluster01.abcde.mongodb.net');
    expect(validated.dbName).toBe('gastro_core_staging');
    expect(validated.collectionName).toBe(ALLOWED_ATLAS_COLLECTION);
    expect(validated.redactedUri).not.toContain('SuperSecret99');
  });

  it('detects duplicate external identities and enforces quarantine & ownership invariants', () => {
    const dupRes = validateLocalCluster01SourceRecords([
      validSourceRecord,
      { ...validSourceRecord },
    ]);
    expect(dupRes.validRecords).toHaveLength(1);
    expect(dupRes.duplicateIds).toEqual(['283796']);
    expect(dupRes.rejectedRecords[0].reasonCode).toBe(
      'DUPLICATE_SOURCE_EXTERNAL_ID',
    );

    const openLeak = validateLocalCluster01SourceRecords([
      { ...validSourceRecord, status: 'open' },
    ]);
    expect(openLeak.validRecords).toHaveLength(0);
    expect(openLeak.rejectedRecords[0].reasonCode).toBe(
      'QUARANTINE_INVARIANT_VIOLATION',
    );

    const badgeLeak = validateLocalCluster01SourceRecords([
      { ...validSourceRecord, isVerified: true },
    ]);
    expect(badgeLeak.validRecords).toHaveLength(0);
    expect(badgeLeak.rejectedRecords[0].reasonCode).toBe(
      'OWNERSHIP_OR_REVIEW_INVARIANT_VIOLATION',
    );
  });

  it('plans inserts, idempotent unchanged dry-run, and detects existing record conflicts without writes', () => {
    const insertPlan = planAtlasTransferDiff({
      sourceRecords: [validSourceRecord],
      targetDocs: [],
      targetClusterHost: 'cluster01.abcde.mongodb.net',
      targetDbName: 'gastro_core_staging',
    });
    expect(insertPlan.atlasWritesExecuted).toBe(false);
    expect(insertPlan.targetCollection).toBe('restaurants');
    expect(insertPlan.plannedInserts).toBe(1);
    expect(insertPlan.quarantinedRecords).toBe(1);

    const idempotentPlan = planAtlasTransferDiff({
      sourceRecords: [validSourceRecord],
      targetDocs: [{ ...validSourceRecord }],
      targetClusterHost: 'cluster01.abcde.mongodb.net',
      targetDbName: 'gastro_core_staging',
    });
    expect(idempotentPlan.atlasWritesExecuted).toBe(false);
    expect(idempotentPlan.plannedInserts).toBe(0);
    expect(idempotentPlan.plannedUpdates).toBe(0);
    expect(idempotentPlan.unchangedRecords).toBe(1);

    const conflictPlan = planAtlasTransferDiff({
      sourceRecords: [validSourceRecord],
      targetDocs: [
        {
          ...validSourceRecord,
          externalSourceId: '999999',
        },
      ],
      targetClusterHost: 'cluster01.abcde.mongodb.net',
      targetDbName: 'gastro_core_staging',
    });
    expect(conflictPlan.conflictCount).toBe(1);
    expect(conflictPlan.conflicts[0].reasonCode).toBe('TARGET_SLUG_COLLISION');
    expect(conflictPlan.plannedInserts).toBe(0);
  });

  it('enforces all future apply gates before allowing any future Atlas write', () => {
    const target = validateAtlasTransferTarget({
      ATLAS_TRANSFER_TARGET_URI:
        'mongodb+srv://atlasUser:Secret@cluster01.abcde.mongodb.net/gastro_core_staging',
      ATLAS_TRANSFER_ALLOWED_HOSTS: 'cluster01.abcde.mongodb.net',
      ATLAS_TRANSFER_TARGET_DB: 'gastro_core_staging',
    });

    expect(() =>
      assertFutureApplyGate(
        {
          applyFlag: false,
          confirmedClusterHost: 'cluster01.abcde.mongodb.net',
          confirmedDbName: 'gastro_core_staging',
          backupVerified: true,
          backupArchivePath: '/backups/pre_import.archive.gz',
          backupSha256: 'abc123',
          dryRunPassed: true,
          projectOwnerApprovalRef: 'OWNER-APPROVED-001',
        },
        target,
      ),
    ).toThrow(/explicit --apply flag/);

    expect(() =>
      assertFutureApplyGate(
        {
          applyFlag: true,
          confirmedClusterHost: 'cluster01.abcde.mongodb.net',
          confirmedDbName: 'gastro_core_staging',
          backupVerified: false,
          dryRunPassed: true,
          projectOwnerApprovalRef: 'OWNER-APPROVED-001',
        },
        target,
      ),
    ).toThrow(/verified external backup/);

    expect(() =>
      assertFutureApplyGate(
        {
          applyFlag: true,
          confirmedClusterHost: 'cluster01.abcde.mongodb.net',
          confirmedDbName: 'gastro_core_staging',
          backupVerified: true,
          backupArchivePath: '/backups/pre_import.archive.gz',
          backupSha256: 'abc123',
          dryRunPassed: true,
          projectOwnerApprovalRef: 'OWNER-APPROVED-001',
        },
        target,
      ),
    ).not.toThrow();
  });
});
