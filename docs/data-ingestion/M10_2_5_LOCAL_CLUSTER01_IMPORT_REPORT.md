# M10.2.5 — Controlled Import of Real Cluster01 Restaurants into Local `gastro_core_test`

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-2-5-local-cluster01-import` (branched from `feature/m10-2-4-normalize-cluster01-restaurants` @ `682347f`)
- **Target Database:** Local Docker MongoDB `gastro_core_test` (`gastrowise-mongo-test:27017` on `kltn-123-gastrowise-be_gastrowise_network`)
- **Database Safety:** **ZERO MongoDB Atlas, original Cluster01, staging, or production connections or writes.** `ingestion.connection.ts` enforces local-only hosts and `dbName === 'gastro_core_test'`.

---

## 1. Dependency Gate & Schema/Pipeline Fix

- **PR #36** (`feature/m10-2-2-controlled-data-ingestion` → `main`) merged (`aa91acb`).
- **PR #37** (`feature/m10-2-3-real-dataset-acquisition` → `feature/m10-2-2-controlled-data-ingestion`) merged (`7223dc7`).
- **PR #38** (`feature/m10-2-4-normalize-cluster01-restaurants` → `feature/m10-2-3-real-dataset-acquisition`) merged (`682347f`).
- **Quarantine & Rating Persistence Fix (Approved):**
  - Added `requiresManualReview?: boolean` and `quarantineReason?: string` to `apps/core-service/src/restaurants/schemas/restaurant.schema.ts`.
  - Updated `libs/shared/src/ingestion/ingestion.pipeline.ts` (`buildInsertRestaurantDoc`, `buildSafeUpdateSetPayload`, `BACKUP_TRACKED_KEYS`, `TARGETED_LOOKUP_PROJECTION`) to persist `requiresManualReview`, `quarantineReason`, `importedRating`, `importedRawRating`, `importedRatingScale`, and `ratingSource`.
  - Added optional `normalizeRecord` hook in `RunIngestionOptions` so `scripts/ingestion/import-cluster01-local.ts` reuses `runRestaurantIngestionPipeline()` directly without duplicating staging, deduplication, ledger, or rollback logic.

---

## 2. Pre-Import Audit & Local Dry-Run (`cluster01-restaurants-local-20261203`)

- **Archive SHA-256 (`temp/source/Cluster01.archive.gz`):** `bcbb69d6f5652001be1d7a1d1a06eb7d701a58de1fae377a9742cd679ce1e43d` (verified match)
- **Dry-Run Results (`--dry-run`):**
  - `targetDb`: `gastro_core_test`
  - `raw_scraped_count`: `178`
  - `valid_record_count`: `178` (`warningRecords: 178`, `rejected_count: 0`)
  - `plannedInserts`: `178`, `plannedUpdates`: `0`, `duplicatesSkipped`: `0`
  - `overallQualityStatus`: `PASSED_WITH_WARNINGS`

---

## 3. Controlled Apply & Post-Import Verification in `gastro_core_test`

- **Apply Command:** `scripts/ingestion/import-cluster01-local.ts --apply --batch-id=cluster01-restaurants-local-20261203`
- **Apply Metrics:**
  - `rawStagedCount`: `178`
  - `inserted_count`: `178` (`matched_count: 0`, `updated_count: 0`, `rejected_count: 0`)
- **Direct MongoDB Verification (`gastro_core_test`):**
  - `restaurants` with `ingestionBatchId = 'cluster01-restaurants-local-20261203'`: **178**
  - Quarantined (`status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'`): **178**
  - Publicly open (`status: 'open'`): **0**
  - Native `reviewsCount === 0`: **178**
  - Imported rating & Foody review metadata persisted (`importedRating`, `importedRawRating`, `importedRatingScale: '10_point'`, `ratingSource`, `foodyReviewsCount`): **178**
  - Batch ledger (`ingestion_batches`): `status: 'applied'`, `targetDb: 'gastro_core_test'`, `inserted_count: 178`
- **Idempotency Dry-Run (`cluster01-restaurants-local-idempotency-check`):**
  - `plannedInserts: 0`, `plannedUpdates: 178` (deterministic `(externalSource, externalSourceId)` match confirmed).

---

## 4. Test & Build Results

- **Jest** (`npx jest libs/shared/src/ingestion/ scripts/ingestion/ apps/core-service/ --silent`): **29/29 suites passed, 222/222 tests passed**
- **ESLint:** **Passed** (0 errors, 0 warnings)
- **Builds** (`npm run build:shared && npm run build:core`): **Passed**
- **Whitespace check** (`git diff feature/m10-2-4-normalize-cluster01-restaurants --check`): **Passed**
