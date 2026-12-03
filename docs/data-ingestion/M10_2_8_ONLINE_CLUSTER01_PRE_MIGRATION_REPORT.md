# M10.2.8 — Online Cluster01 Pre-Migration, Backup & Schema Readiness Report

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-2-8-staging-atlas-pre-migration` (branched from `feature/m10-2-7-full-archive-normalization` @ `9b2f8d6`; PR #39, #40, #41 are still `open`)
- **Atlas Writes Executed:** **ZERO** (No online data migration or demo seeding occurred).

---

## 1. Verified Atlas Target & Authentication Blocker

- **Target Cluster Host:** `cluster01.adts0oq.mongodb.net`
- **Confirmed Staging Databases (Owner-Approved):**
  - Core Service: `gastro_core_staging`
  - Planning Service: `gastro_planning_staging`
- **Forbidden Databases (Verified Excluded):** `gastrowise`, `gastro_core`, `gastro_planning` (`ATLAS_TRANSFER_ALLOW_PRODUCTION_DB` remains unset/disabled).
- **Read-Only Atlas Inspection & `mongodump` Backup Status:** **BLOCKED BY CREDENTIALS**
  - Attempting read-only `MongoClient.connect()` using `.env`'s `MONGODB_URI` against `cluster01.adts0oq.mongodb.net` failed with:
    `MongoServerError: bad auth : authentication failed` (`code: 8000, codeName: 'AtlasError'`).
  - Consequently, live Atlas collection counts, live Atlas index inventory, `mongodump` backup archives (`~/gastrowise-backups/m10-2-8/`), backup SHA-256 checksums, and live Atlas read-only dry-run could **not** be executed yet.

---

## 2. Normalized Artifact SHA-256 Checksums (Verified Locally)

| Artifact | Records | SHA-256 |
|---|---|---|
| `temp/source/Cluster01.archive.gz` | 178 restaurants / 761 reviews | `bcbb69d6f5652001be1d7a1d1a06eb7d701a58de1fae377a9742cd679ce1e43d` |
| `.temp/normalized/cluster01/restaurants.normalized.json` | 178 | `7f8a5ce1ad0b2da0057f1533b7d48f460bf34331ea4741d50b9594491efd3d30` |
| `.temp/normalized/cluster01/reviews.normalized.json` | 760 (`external_reviews`) | `24f6ece7225fa28629e1c65e15ec015b30f472ca6c2b7c3dd616dce40c54bba8` |

---

## 3. Local Dry-Run & `ExternalReview` Schema Readiness

- **Local Dry-Run (`scripts/ingestion/prepare-atlas-transfer.ts`, `local_only_validation`):**
  - `sourceBatchId`: `cluster01-restaurants-local-20261203`
  - `sourceRecordCount`: `178`, `plannedInserts`: `178`, `plannedUpdates`: `0`, `rejectedRecords`: `0`, `quarantinedRecords`: `178` (`status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'`).
- **Dedicated `ExternalReview` Schema (`apps/core-service/src/reviews/schemas/external-review.schema.ts`):**
  - Collection: `external_reviews` (strictly separated from native `reviews`).
  - Unique deterministic index: `{ externalSource: 1, externalSourceReviewId: 1 }` (`uniq_external_review_source_id`).
  - Data minimization & safety: `nativeUserId: null`, `legacyExternalUserHash` (SHA-256 hash instead of raw PII), `status: 'quarantined'`, `requiresManualReview: true`.
  - Registered in `ReviewsModule` (`apps/core-service/src/reviews/reviews.module.ts`) and verified by `external-review.schema.spec.ts`.

---

## 4. Planned Demo Seed Collection Mapping (`isDemo: true`, Not Executed)

| Database | Collection | Ownership | Planned Demo Strategy |
|---|---|---|---|
| `gastro_core_staging` | `menu_items` | Core Service | Synthetic Vietnamese dishes linked to valid `restaurants._id`, `isDemo: true` |
| `gastro_core_staging` | `users` | Core Service | Synthetic demo accounts only (never legacy `gastrowise.users` passwords/OTPs), `isDemo: true` |
| `gastro_core_staging` | `taste_dna_profiles` | Core Service | Linked to demo `users._id`, `isDemo: true` |
| `gastro_core_staging` | `user_interactions` | Core Service | Linked to demo `users._id` and valid `restaurants._id`, `isDemo: true` |
| `gastro_planning_staging` | `itineraries` | Planning Service | Linked to demo `users._id` and valid `restaurants._id`, `isDemo: true` |

---

## 5. Automated Tests & Build Evidence

- **Jest** (`npx jest libs/shared/src/ingestion/ scripts/ingestion/ apps/core-service/ --silent`): **32/32 suites passed, 237/237 tests passed**
- **ESLint:** **Passed** (0 errors, 0 warnings)
- **Builds** (`npm run build:shared && npm run build:core`): **Passed**
- **Whitespace check** (`git diff feature/m10-2-7-full-archive-normalization --check`): **Passed**

---

## 6. Remaining Blockers & Owner Action Required

1. **Provide valid Atlas staging credentials** (`ATLAS_TRANSFER_TARGET_URI` / updated `MONGODB_URI` with read/backup access to `gastro_core_staging` and `gastro_planning_staging` on `cluster01.adts0oq.mongodb.net`).
2. **Re-run read-only inspection + `mongodump` backup** outside the repo (`~/gastrowise-backups/m10-2-8/`), verify offline restore + SHA-256, and run live read-only Atlas dry-run.
3. **Explicit owner approval** before executing any future `--apply` or demo seeding against `gastro_core_staging` / `gastro_planning_staging`.
