# M10.2.6 — Safe Cluster01 Atlas Data Transfer Preparation Report

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-2-6-atlas-transfer-preparation` (branched from `feature/m10-2-5-local-cluster01-import` @ `e709dc2`; PR #39 is currently `open` targeting `main`)
- **Atlas Safety Confirmation:** **NO MongoDB Atlas connection, read, backup, or write operation was executed during M10.2.6.** Zero records were uploaded to Atlas.

---

## 1. Architecture & Target Database Identification

Inspection of `apps/core-service/src/app.module.ts`, `docs/database/M8_DATABASE_ARCHITECTURE_AUDIT.md`, and `docs/database/M8_3_STAGING_READINESS_CHECKLIST.md` establishes the GastroWise Core database naming convention:
- **Staging Core DB:** `gastro_core_staging` (default approved target for Atlas transfer preparation)
- **Production Core DB:** `gastro_core` (rejected unless `ATLAS_TRANSFER_ALLOW_PRODUCTION_DB=true` is explicitly provided)
- **Local Docker Test DB:** `gastro_core_test` (strictly forbidden for Atlas transfer)
- **Legacy Archive DB:** `gastrowise` (retired; strictly forbidden)

**Unresolved Target Configuration:**
Because `ATLAS_TRANSFER_TARGET_URI`, `ATLAS_TRANSFER_ALLOWED_HOSTS`, and `ATLAS_TRANSFER_TARGET_DB` are not configured in this environment, live read-only Atlas verification could not be performed, and the dry-run executed cleanly in `local_only_validation` mode.

---

## 2. Source & Target Validation Strategy

- **Target Validation (`validateAtlasTransferTarget` in `libs/shared/src/ingestion/atlas-transfer.ts`):**
  - Reads `ATLAS_TRANSFER_TARGET_URI`, `ATLAS_TRANSFER_ALLOWED_HOSTS`, and `ATLAS_TRANSFER_TARGET_DB` from environment variables only (never logged or printed; credentials redacted via `redactSensitiveString()`).
  - Rejects local/test hosts (`localhost`, `127.0.0.1`, `::1`, `mongo-test`, `gastrowise-mongo-test`) and any host outside `ATLAS_TRANSFER_ALLOWED_HOSTS`.
  - Rejects `gastro_core_test`, `gastrowise`, `admin`, `local`, `config`, `test`, and any unknown DB name.
  - Targets **only** the `restaurants` collection (`ALLOWED_ATLAS_COLLECTION = 'restaurants'`).
- **Source Validation (`validateLocalCluster01SourceRecords`):**
  - Reads **only** `gastro_core_test.restaurants` where `ingestionBatchId = 'cluster01-restaurants-local-20261203'`.
  - Enforces all 178 records retain `externalSource: 'foody_shopeefood'`, unique `externalSourceId`, `status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'`, `reviewsCount: 0`, `isVerified: false`, `isFeatured: false`.

---

## 3. Duplicate, Idempotency & Quarantine Handling

- **Deterministic Identity:** `(externalSource, externalSourceId)` via `planAtlasTransferDiff()`.
- **Diff Categories:** Distinguishes `plannedInserts`, `plannedUpdates`, `unchangedRecords` (idempotent repeat dry-run), `conflictCount` (duplicate keys or `slug` collisions with a different `externalSourceId`), and `rejectedRecords`.
- **Ownership & Quarantine Preservation:** User-owned fields (`ownerId`, native `reviewsCount`, `isVerified`, `isFeatured`, `createdAt`) are never overwritten; all 178 records remain `status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'`.

---

## 4. Dry-Run Results & Evidence

Command executed against local Docker `gastro_core_test` (`--apply` is strictly blocked in `scripts/ingestion/prepare-atlas-transfer.ts`):

```bash
set -a && source .env.docker.local && set +a
docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
  -v "$PWD":/work -w /work \
  -e CORE_DB_NAME=gastro_core_test \
  -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@gastrowise-mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
  node:24-alpine \
  npx ts-node -r tsconfig-paths/register scripts/ingestion/prepare-atlas-transfer.ts \
    --report-out=.temp/normalized/cluster01/atlas-transfer-dry-run.json
```

Observed output:
- `mode`: `local_only_validation`
- `atlasVerificationPerformed`: `false`
- `atlasWritesExecuted`: `false`
- `unresolvedTargetConfig`: `["ATLAS_TRANSFER_TARGET_URI", "ATLAS_TRANSFER_ALLOWED_HOSTS", "ATLAS_TRANSFER_TARGET_DB"]`
- `sourceBatchId`: `cluster01-restaurants-local-20261203`
- `sourceRecordCount`: `178`
- `targetExistingRecordCount`: `null` (Atlas not configured)
- `plannedInserts`: `178`
- `plannedUpdates`: `0`
- `unchangedRecords`: `0`
- `conflictCount`: `0`
- `rejectedRecords`: `0`
- `quarantinedRecords`: `178`

---

## 5. Pre-Import Backup Instructions (NOT Executed in M10.2.6)

Before any future approved Atlas import, store an encrypted/compressed backup **outside** the Git repository (e.g., `~/gastrowise-backups/`):

```bash
mkdir -p ~/gastrowise-backups
mongodump \
  --uri="${ATLAS_TRANSFER_TARGET_URI}" \
  --db="${ATLAS_TRANSFER_TARGET_DB}" \
  --archive="$HOME/gastrowise-backups/pre_cluster01_import_$(date +%Y%m%dT%H%M%S).archive.gz" \
  --gzip
```

Verify backup integrity offline before proceeding:
1. Record SHA-256: `shasum -a 256 ~/gastrowise-backups/<backup_file>.archive.gz`
2. Test-restore into an ephemeral `--network none` `mongo:7.0` container and verify collection counts match the pre-import target baseline.

---

## 6. Future Approved Import Gates (`assertFutureApplyGate`)

Any future apply script must enforce all 5 gates in `assertFutureApplyGate()`:
1. Explicit `--apply` flag (`applyFlag: true`).
2. Exact confirmation of target host (`ATLAS_TRANSFER_ALLOWED_HOSTS`) and target database (`ATLAS_TRANSFER_TARGET_DB`).
3. Verified external backup archive path and SHA-256 (`backupVerified: true`).
4. Passing read-only Atlas dry-run (`dryRunPassed: true`, `conflictCount === 0`, `rejectedRecords === 0`).
5. Explicit project-owner approval reference (`projectOwnerApprovalRef`).

---

## 7. Automated Test & Build Results

- **Jest** (`npx jest libs/shared/src/ingestion/ scripts/ingestion/ apps/core-service/ --silent`): **30/30 suites passed, 228/228 tests passed** (includes 6 new test suites in `libs/shared/src/ingestion/atlas-transfer.spec.ts`).
- **ESLint:** **Passed** (0 errors, 0 warnings).
- **Builds** (`npm run build:shared && npm run build:core`): **Passed**.
