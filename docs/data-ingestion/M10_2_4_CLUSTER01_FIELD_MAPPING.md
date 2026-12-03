# M10.2.4 — Cluster01 Legacy `gastrowise.restaurants` Field Mapping

- **Date:** 2026-12-03
- **Source Archive:** `temp/source/Cluster01.archive.gz` (SHA-256: `bcbb69d6f5652001be1d7a1d1a06eb7d701a58de1fae377a9742cd679ce1e43d`)
- **Source Collection:** `gastrowise.restaurants` (178 documents)
- **Target Schema (Source of Truth):** `apps/core-service/src/restaurants/schemas/restaurant.schema.ts` (`Restaurant`) & `apps/core-service/src/restaurants/dto/create-restaurant.dto.ts` (`CreateRestaurantDto`) & `libs/shared/src/ingestion/ingestion.types.ts` (`NormalizedRestaurantCandidate`)

---

## 1. Classification Legend

- **MAPPED**: Direct or 1-to-1 normalized mapping to an existing Core `Restaurant` schema field.
- **DERIVED**: Computed or composed from one or more legacy fields into an existing Core `Restaurant` schema field.
- **OPTIONAL**: Legacy field with no dedicated Core column; preserved in `rawPreserved.sourceMetadata` or folded into another Core field if unambiguous.
- **UNMAPPED**: Legacy/system field intentionally not mapped to a Core column (e.g., legacy `_id`, `updatedAt`) and preserved only in `rawPreserved.sourceMetadata` for audit traceability.
- **REJECTED**: Legacy value that fails validation or violates ownership/safety rules (rejected or quarantined, never silently fabricated).

---

## 2. Field Mapping Table

| Legacy field | Current GastroWise field | Classification | Transformation | Required? | Notes |
|---|---|---|---|---|---|
| `_id` | `rawPreserved.sourceMetadata.legacyMongoId` | UNMAPPED | Extract `$oid` string; do **not** overwrite Core `_id` | No | Core uses deterministic identity `(externalSource, externalSourceId)` for idempotent upserts. |
| `restaurantId` | `externalSourceId` (+ `externalSource: 'foody_shopeefood'`) | MAPPED | Trim non-empty string | **Yes** | Missing/empty `restaurantId` triggers `REJECTED` (`MISSING_EXTERNAL_ID`). All 178 records have unique IDs. |
| `tenQuan` | `tenQuan` | MAPPED | Trim whitespace, collapse internal runs of whitespace, preserve Vietnamese Unicode (NFC) | **Yes** | Missing/empty `tenQuan` triggers `REJECTED` (`MISSING_NAME`). |
| `diaChi` | `diaChi` | MAPPED / DERIVED | Trim `diaChi`; append `quan` and `thanhPho` if non-empty and not already contained in `diaChi`; preserve raw components in `sourceMetadata` | **Yes** (Warning if missing) | Missing `diaChi` emits `WARNING` (`MISSING_ADDRESS`). |
| `quan` | `diaChi` (composed) / `rawPreserved.sourceMetadata.quan` | OPTIONAL | Folded into composed `diaChi` when missing from `diaChi`; preserved in `sourceMetadata` | No | Core `Restaurant` schema has no standalone `quan` column. |
| `khuVuc` | `rawPreserved.sourceMetadata.khuVuc` | OPTIONAL | Trimmed if string; `null` preserved | No | Core `Restaurant` schema has no standalone `khuVuc` column (78/178 records are `null`). |
| `thanhPho` | `cityId` | DERIVED | `'TP. HCM'` (case-insensitive / HCMC aliases) → `'hcmc'`; `'Hà Nội'` → `'hanoi'`; fallback trimmed value | No | Matches `deriveCityId()` in `ingestion.normalizer.ts`. All 178 records are `'TP. HCM'` → `'hcmc'`. |
| `lat`, `lon` | `lat`, `lon`, `location` | MAPPED | Validate via `parseValidCoordinatePair(lat, lon)` (`-90..90`, `-180..180`, non-`[0,0]`) | No (Warning if invalid/missing) | Invalid or `[0,0]` coordinates set `lat=undefined`, `lon=undefined`, `location=null` and emit `WARNING` (`INVALID_COORDINATES`). |
| `location` | `location` | MAPPED | Validate GeoJSON `Point` (`[lon, lat]`) and cross-check consistency with `lat`/`lon` via `toGeoJsonPoint(lat, lon)` | No | Core 2dsphere index requires `null` or valid GeoJSON `Point`. Never defaults to `[0,0]` or District 1. |
| `diemTrungBinh` | `diemTrungBinh`, `rawRating`, `ratingScale`, `_ratingNormalized`, `importedRating`, `importedRawRating`, `importedRatingScale`, `ratingSource` | DERIVED | Cluster01 ratings are Foody **10-point** (`0.0..10.0`). Formula: `diemTrungBinh = Number((rawRating / 2).toFixed(1))` clamped `[0, 5]`; `ratingScale = '10_point'`; `_ratingNormalized = true`; if `rawRating === 0` → `ratingSource = 'none'`, else `'imported'`. | No | Out-of-range (`<0` or `>10` or non-finite) triggers `REJECTED` (`INVALID_RATING`). Zero (`0`) emits `INFO`/`WARNING` (`UNRATED_ZERO`). |
| `reviewsCount` | `foodyReviewsCount` (and Core `reviewsCount = 0`) | MAPPED | Legacy `reviewsCount` is Foody's review count → `foodyReviewsCount`. Core `reviewsCount` (GastroWise user reviews) is strictly set to `0`. | No | Preserves M12.5 separation between imported Foody counts and native GastroWise reviews. |
| `giaMin`, `giaMax`, `priceRange` | `giaCa` | DERIVED | Validate `giaMin >= 0`, `giaMax >= 0`, `giaMin <= giaMax`. If both `> 0` and valid: use trimmed `priceRange` or format `${giaMin}đ - ${giaMax}đ`. If `0 / 0` or missing: `giaCa = ''` + `WARNING` (`MISSING_PRICE`). If invalid (`giaMin > giaMax` or `< 0`): `giaCa = ''` + `WARNING` (`INVALID_PRICE_RANGE`). | No | Never fabricates missing prices (60/178 records have `0 / 0 / ""`). |
| `cuisines`, `tags` | `tags` | DERIVED | Merge `cuisines[]` + `tags` (split on `,`), trim, deduplicate case-insensitively preserving Vietnamese diacritics, format via `formatRestaurantTagsString()` | No | Empty tags emit `WARNING` (`MISSING_TAGS`). |
| `openingTime` | `gioMoCua` | MAPPED | Validate `HH:MM - HH:MM` (hours `00..23`, mins `00..59`; `24:00` disallowed or normalized only if explicit). Missing → `''` + `WARNING` (`MISSING_OPENING_HOURS`). Malformed → `''` + `WARNING` (`INVALID_OPENING_HOURS`). | No | Never invents schedules (1/178 record has `""`). |
| `avatarUrl` | `avatarUrl` | MAPPED | Validate HTTP/HTTPS URL; invalid URL cleared + `WARNING` (`INVALID_AVATAR_URL`) | No | Preserved in `rawPreserved.avatarUrl`. |
| `urlGoc` | `urlGoc` | MAPPED | Relative Foody path (`/ho-chi-minh/...`) → `https://www.foody.vn${urlGoc}`; full HTTP/HTTPS URL preserved; malformed URL triggers `REJECTED` (`MALFORMED_URL`). | No | All 178 records start with `/` and normalize unambiguously to `https://www.foody.vn/...`. |
| `slug` | `slug` | MAPPED | Trim string; fallback to `slugify(tenQuan)` if missing | No | All 178 records have unique slugs. |
| `contactPhone` | `contactPhone` | MAPPED | Trim whitespace and trailing commas/semicolons (e.g. `'0904500560,'` → `'0904500560'`) | No | 176/178 empty; 2/178 have trailing commas cleaned. |
| `isVerified`, `isFeatured` | `isVerified = false`, `isFeatured = false` (legacy stored in `rawPreserved.sourceMetadata`) | UNMAPPED / OWNERSHIP-PROTECTED | Do **not** auto-promote legacy admin/AI flags into Core; default `false` | No | 1/178 record (`1217150`) has legacy `isVerified: true, isFeatured: true`; preserved in `sourceMetadata` for manual review. |
| `updatedAt` | `rawPreserved.sourceMetadata.legacyUpdatedAt` | UNMAPPED | Extract `$date` ISO string into `sourceMetadata` | No | Core Mongoose `timestamps: true` manages `createdAt` / `updatedAt`. |
| *(absent `status`)* | `status`, `requiresManualReview`, `quarantineReason` | DERIVED (FAIL-CLOSED) | Missing upstream `status` → `status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'` | **Yes** | Per M10.2.3 fail-closed rule: legacy records must **never** be marked `'open'` automatically. |

---

## 3. Core Schema Compatibility Notes

- No changes were made to `apps/core-service/src/restaurants/schemas/restaurant.schema.ts` or `CreateRestaurantDto`.
- Existing Core indexes remain compatible:
  - `location: '2dsphere'`
  - `{ status: 1, diemTrungBinh: -1 }`
  - `{ tenQuan: 'text', tags: 'text' }`
  - `{ externalSource: 1, externalSourceId: 1 }` (partial filter expression)
  - `{ slug: 1 }`, `{ urlGoc: 1 }`, `{ normalizedNameAddressKey: 1 }`, `{ tenQuan: 1, diaChi: 1 }`, `{ ingestionBatchId: 1 }`
