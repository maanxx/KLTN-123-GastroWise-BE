# M10.2.7 — Multi-Collection Normalization & Cross-Collection Integrity Report

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-2-7-full-archive-normalization` (branched from `feature/m10-2-6-atlas-transfer-preparation` @ `b5290be`; PR #40 is `open` targeting `main`, PR #39 is `open` targeting `main`)
- **Archive:** `temp/source/Cluster01.archive.gz` (SHA-256: `bcbb69d6f5652001be1d7a1d1a06eb7d701a58de1fae377a9742cd679ce1e43d`)
- **Database Safety:** **ZERO Atlas connections, zero remote writes, zero staging/production writes.** Existing 178 local restaurants in `gastro_core_test` (`cluster01-restaurants-local-20261203`) were preserved untouched (`status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'`).

---

## 1. Per-Collection Normalization Summary

Full 18-collection inventory across 3 databases (`gastrowise`, `sample_mflix`, `test`) is documented in [`M10_2_7_FULL_ARCHIVE_INVENTORY.md`](./M10_2_7_FULL_ARCHIVE_INVENTORY.md).

| Namespace | Extracted | Decision | Normalized Target | Valid | Warning | Rejected | Duplicates | Notes |
|---|---|---|---|---|---|---|---|---|
| `gastrowise.restaurants` | **178** | `NORMALIZE` | `gastro_core_test.restaurants` (M10.2.5) | 0 | **178** | 0 | 0 | All 178 quarantined (`status: 'closed'`, `requiresManualReview: true`, `MISSING_UPSTREAM_STATUS`). Preserved untouched. |
| `gastrowise.reviews` | **761** | `NORMALIZE` | `external_reviews` (dedicated collection) | 0 | **760** | **1** | **1** (`DUPLICATE_EXTERNAL_REVIEW`) + 33 same-user multi-review warnings | 759 external Foody (10-pt → 5-pt) + 1 legacy native-shaped (5-pt, no `userId`). Never mixed into native `reviews`. |
| `gastrowise.menu_items` | **0** | `DEFER` | — | 0 | 0 | 0 | 0 | 0 menu/dish/category documents in archive; requires separate menu acquisition. |
| `gastrowise.contacts` | **4** | `EXCLUDE` | — | — | — | — | — | Sensitive PII (`name`, `phone`, `email`, `message`). |
| `gastrowise.itineraries` | **2** | `REQUIRES_OWNER_APPROVAL` (Excluded) | — | — | — | — | — | Private user trip plans (`0/2` valid `user_id` refs, `2/4` valid stop refs). |
| `gastrowise.users` | **2** | `EXCLUDE` | — | — | — | — | — | Sensitive PII & password hashes (`email`, `password`, `phone`, `resetOtp`). |
| `gastrowise.taste_dna_profiles` | **0** | `EXCLUDE` | — | — | — | — | — | Empty collection. |
| `gastrowise.user_interactions` | **0** | `EXCLUDE` | — | — | — | — | — | Empty collection. |
| `sample_mflix.*` (7 collections) | **67,661** | `EXCLUDE` | — | — | — | — | — | Unrelated MongoDB Atlas sample movie dataset. |
| `test.*` (3 collections) | **1** | `EXCLUDE` | — | — | — | — | — | Empty (`restaurants`, `reviews`) + 1 test user PII (`test.users`). |

---

## 2. Review Normalization & Linkage Statistics (`gastrowise.reviews`)

- **Total Extracted:** **761**
- **Linked to the 178 Normalized Restaurants:** **761 / 761** (`100%`)
- **Orphan / Unlinked Reviews:** **0**
- **Origin Breakdown (among 760 normalized candidates):**
  - `external_foody`: **759** (`ratingScale: '10_point'`, `normalizedRating5 = round(rawRating / 2, 1)`)
  - `legacy_native_unverified_user`: **1** (`ratingScale: '5_point'`, `userId` missing → flagged `LEGACY_NATIVE_REVIEW_UNVERIFIED_USER`)
- **Quarantine Preservation:** All **760** normalized reviews carry `status: 'quarantined'`, `requiresManualReview: true`, `quarantineReason: 'LINKED_RESTAURANT_QUARANTINED'`, `nativeUserId: null`.
- **Architecture Proposal:** External reviews must live in a dedicated **`external_reviews`** collection (not Core `reviews`), preserving native `reviewsCount === 0` on imported restaurants and avoiding `uniq_user_restaurant_review` (`ObjectId` `userId`) conflicts.

---

## 3. Local Git-Ignored Output Artifacts (`.temp/normalized/cluster01/`)

- `.temp/extracted/cluster01/archive-inventory.json`
- `.temp/extracted/cluster01/reviews.raw.json`
- `.temp/normalized/cluster01/reviews.normalized.json` (760 normalized `external_reviews` records)
- `.temp/normalized/cluster01/reviews.validation.json` (761 per-record validations)
- `.temp/normalized/cluster01/reviews.summary.json`
- `.temp/normalized/cluster01/full-archive-normalization-summary.json`

---

## 4. Test, Lint & Build Results

- **Jest** (`npx jest libs/shared/src/ingestion/ scripts/ingestion/ apps/core-service/ --silent`): **31/31 suites passed, 233/233 tests passed** (includes `libs/shared/src/ingestion/cluster01-review.normalizer.spec.ts`).
- **ESLint:** **Passed** (0 errors, 0 warnings).
- **Builds** (`npm run build:shared && npm run build:core`): **Passed**.

---

## 5. Readiness & Remaining Blockers

- **Ready for local import:** `gastrowise.restaurants` (178, already imported in M10.2.5) and `gastrowise.reviews` (760 normalized into dedicated `external_reviews` schema).
- **Remaining Blockers:**
  1. Manual review of the 178 quarantined restaurants (`status: 'closed'`, `MISSING_UPSTREAM_STATUS`) before any public activation.
  2. Dedicated `ExternalReview` Mongoose schema/repository if importing `external_reviews` into `gastro_core_test` / Atlas.
  3. Separate menu/dish acquisition (0 menu items exist in `Cluster01.archive.gz`).
  4. Merging PR #39 (`main`) and PR #40 (`main`) before merging M10.2.7.
