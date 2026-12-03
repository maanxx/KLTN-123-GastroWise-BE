# M10.2.4 — Cluster01 Legacy Restaurant Dataset Normalization Report

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-2-4-normalize-cluster01-restaurants` (branched from `feature/m10-2-3-real-dataset-acquisition` @ `7223dc7`, which depends on open PR #37 → open PR #36)
- **Database Safety:** **NO MongoDB Atlas / Cluster01 / staging / production database connections or writes were performed.** Extraction ran inside an ephemeral `--network none` local `mongo:7.0` container using `--nsInclude="gastrowise.restaurants"`, and normalization ran purely offline in memory.

---

## 1. Source Dataset & Reproducible Extraction Summary

- **Archive Filename:** `temp/source/Cluster01.archive.gz` (unchanged, Git-ignored)
- **Archive SHA-256:** `bcbb69d6f5652001be1d7a1d1a06eb7d701a58de1fae377a9742cd679ce1e43d`
- **Extraction Script:** [`scripts/ingestion/extract-cluster01-restaurants.sh`](../../scripts/ingestion/extract-cluster01-restaurants.sh)
- **Exact Reproducible Command:**
  ```bash
  bash scripts/ingestion/extract-cluster01-restaurants.sh
  ```
- **Prerequisites:** Local `docker` CLI with `mongo:7.0` image and `temp/source/Cluster01.archive.gz`.
- **Isolation & Safety:** Runs `mongod`, `mongorestore --nsInclude="gastrowise.restaurants"`, and `mongoexport` inside an ephemeral `docker run --rm --network none` container bound only to `127.0.0.1:27017` inside the container. Fails immediately if extracted count != `178`.
- **Extracted Output Path (Git-ignored):** `.temp/extracted/cluster01/restaurants.raw.json` (`139,190` bytes)
- **Source Collection:** `gastrowise.restaurants`
- **Extracted Record Count:** **178** (out-of-scope collections such as `reviews` [761], `users`, `contacts`, `itineraries` were **not** restored or processed).
- **Cleanup Procedure:** The ephemeral Docker container is removed automatically via `--rm`; temporary extracted/normalized artifacts can be deleted anytime via `rm -rf .temp/extracted/cluster01 .temp/normalized/cluster01` without touching `temp/source/Cluster01.archive.gz`.

---

## 2. Current Target Schema Summary

- **Canonical Schema:** `Restaurant` (`apps/core-service/src/restaurants/schemas/restaurant.schema.ts`) and `CreateRestaurantDto` (`apps/core-service/src/restaurants/dto/create-restaurant.dto.ts`).
- **Ingestion Contract:** `NormalizedRestaurantCandidate` (`libs/shared/src/ingestion/ingestion.types.ts`).
- **Key Target Constraints:**
  - Deterministic external identity: `(externalSource, externalSourceId)`.
  - `location`: `null` or strict GeoJSON `Point` (`[lon, lat]` in WGS84 bounds, non-`[0,0]`).
  - `diemTrungBinh`: GastroWise 5-point scale (`[0.0, 5.0]`), paired with `rawRating`, `ratingScale: '10_point'`, `_ratingNormalized: true`, `importedRating`, `importedRawRating`, `importedRatingScale`, `ratingSource`.
  - `reviewsCount`: strictly `0` for newly imported records (Foody legacy `reviewsCount` maps to `foodyReviewsCount`).
  - `status`: `['open', 'closed', 'pending']` — fail-closed to `'closed'` with `requiresManualReview: true` when upstream status is missing/unknown.
  - Core schema was **not modified**.

---

## 3. Field Mapping Summary

Full table documented in [`M10_2_4_CLUSTER01_FIELD_MAPPING.md`](./M10_2_4_CLUSTER01_FIELD_MAPPING.md):

- **MAPPED:** `restaurantId` → `externalSourceId`, `tenQuan`, `diaChi`, `lat`/`lon`/`location`, `reviewsCount` → `foodyReviewsCount`, `openingTime` → `gioMoCua`, `avatarUrl`, `urlGoc`, `slug`, `contactPhone`.
- **DERIVED:** `thanhPho` → `cityId` (`'hcmc'`), `diemTrungBinh` (10-pt → 5-pt), `giaMin`/`giaMax`/`priceRange` → `giaCa`, `cuisines`+`tags` → `tags`, absent `status` → `'closed'` (`MISSING_UPSTREAM_STATUS`).
- **OPTIONAL:** `quan` (composed into `diaChi`), `khuVuc` (preserved in `sourceMetadata`).
- **UNMAPPED:** `_id`, `updatedAt`, `isVerified`, `isFeatured` (ownership-protected; preserved in `rawPreserved.sourceMetadata`).

---

## 4. Extracted & Validation Counts

| Metric | Count | Notes |
|---|---|---|
| Total extracted records | **178** | Matches expected 178 |
| `VALID` | **0** | 0 records have explicit upstream `status` |
| `WARNING` | **178** | All 178 quarantined due to missing upstream `status` (`MISSING_UPSTREAM_STATUS`) |
| `REJECTED` | **0** | All 178 have valid `restaurantId`, `tenQuan`, coordinates, URLs, and `[0,10]` ratings |
| **Check (`VALID + WARNING + REJECTED`)** | **178** | `0 + 178 + 0 = 178` |
| Duplicate `restaurantId` | **0** | 178 unique `restaurantId`, 178 unique `slug`, 178 unique `urlGoc` |
| Quarantined (`status: 'closed'`, `requiresManualReview: true`) | **178** | Fail-closed; not publicly discoverable |

---

## 5. Missing-Field & Issue Statistics

| Error / Warning Code | Severity | Field | Count |
|---|---|---|---|
| `MISSING_UPSTREAM_STATUS` | `warning` | `IsActive/RestaurantStatus/status` | **178** |
| `MISSING_PRICE` | `warning` | `giaMin/giaMax` | **60** (`0 / 0 / ""`) |
| `MISSING_OPENING_HOURS` | `warning` | `openingTime` | **1** (`""`) |

Additional observed data characteristics:
- **Coordinates:** 178/178 valid WGS84 coordinates and GeoJSON `Point` (`0` invalid, `0` `[0,0]`).
- **Ratings:** 98/178 have `diemTrungBinh > 5.0` (up to `10.0`), 6/178 have `0 < diemTrungBinh <= 5.0` (3-decimal Foody 10-pt averages), 74/178 have `0.0` (`reviewsCount = 0`).
- **Contact Phone:** 176/178 empty; 2/178 had trailing commas (`"0904500560,"`) stripped cleanly.
- **Admin/AI Badges:** 1/178 (`1217150`) had legacy `isVerified: true, isFeatured: true`; reset to `false` in normalized output and preserved in `sourceMetadata` for manual review.

---

## 6. Transformation Rules Applied

1. **Identity:** `externalSource = 'foody_shopeefood'`, `externalSourceId = String(restaurantId).trim()`.
2. **Text:** Unicode `NFC`, whitespace collapsed, Vietnamese diacritics preserved.
3. **Address & City:** `diaChi` composed with `quan` and `thanhPho` when not already present; `thanhPho: 'TP. HCM'` → `cityId: 'hcmc'`.
4. **Ratings:** Explicit 10-point → 5-point formula `diemTrungBinh = Number((rawRating / 2).toFixed(1))` clamped `[0, 5]`; `ratingScale: '10_point'`, `_ratingNormalized: true`, `ratingSource: rawRating > 0 ? 'imported' : 'none'`, `reviewsCount: 0`.
5. **Prices & Hours:** Never fabricated; `0/0` price → `giaCa: ''` (`MISSING_PRICE`); `""` hours → `gioMoCua: ''` (`MISSING_OPENING_HOURS`).
6. **Tags:** Merged `cuisines` + `tags`, deduplicated case-insensitively.
7. **URLs:** Relative Foody `/...` paths prefixed with `https://www.foody.vn`.
8. **Status:** Fail-closed via `resolveUpstreamRestaurantStatus()` → `status: 'closed'`, `requiresManualReview: true`.

---

## 7. Local Output Artifacts (Git-Ignored)

Reproducible normalization command:
```bash
npx ts-node -r tsconfig-paths/register scripts/ingestion/normalize-cluster01.ts
```

Generated under `.temp/normalized/cluster01/` (and `.temp/extracted/cluster01/`):
- `.temp/extracted/cluster01/restaurants.raw.json` (178 raw legacy documents, `139,190` bytes)
- `.temp/normalized/cluster01/restaurants.normalized.json` (178 normalized Core-compatible records, `393,726` bytes)
- `.temp/normalized/cluster01/restaurants.validation.json` (178 per-record validation classifications & issues, `116,242` bytes)
- `.temp/normalized/cluster01/normalization-summary.json` (batch summary & checksums, `1,031` bytes)

---

## 8. Known Limitations & Recommended Next Steps

- **Limitation 1 (Status):** All 178 legacy records lack `status` / `IsActive` and are quarantined as `closed` (`requiresManualReview: true`).
- **Limitation 2 (Pricing & Hours):** 60 records lack prices (`0 / 0`) and 1 record lacks `openingTime`.
- **Limitation 3 (Menus):** 0 menu items exist in `Cluster01.archive.gz`.
- **Recommended Next Step:** Human/admin review of the 178 quarantined records (confirming active status before setting `status: 'open'`), and once PR #36 and PR #37 are merged, run M10.2.2 `ingestion.cli.ts` in `dry-run` against a dedicated disposable staging DB (`gastro_core_staging`) only after approval.
