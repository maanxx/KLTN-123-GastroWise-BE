# GastroWise — Controlled Foody / ShopeeFood Data Ingestion Guide

> **Safety Notice:** This pipeline defaults to `--dry-run`, enforces a fail-closed guard against `mongodb+srv://` / Atlas URIs, and is strictly approved for isolated local Docker `gastro_core_test` execution unless explicit production change control is approved.

---

## 1. Architecture

```text
Captured Raw JSON/JSONL (e.g. crawl_shopeefood.py --out / fixtures)
  │
  ▼  1. Parse & SHA-256 Checksum
  │
  ▼  2. Raw Staging (`restaurants_raw_staging`, tagged with `batchId`)
  │
  ▼  3. Validation & Normalization (`libs/shared/src/ingestion/ingestion.normalizer.ts`)
  │     - Reject missing Name or missing external identity
  │     - Null-safe GeoJSON (`location: null` on `[0,0]` / out-of-bounds GPS)
  │     - 10-point Foody rating normalization (`ratingScale: '10_point'`, native `reviewsCount: 0`)
  │     - No fabrication of missing prices, opening hours, or ratings
  │
  ▼  4. Deterministic Deduplication
  │     - Tier 1: `(externalSource, externalSourceId)`
  │     - Tier 2: canonical `slug` / `urlGoc`
  │     - Tier 3: normalized `(tenQuan, diaChi)`
  │
  ▼  5. Idempotent Bulk Upsert + Batch Ledger (`restaurants` + `ingestion_batches`)
        - Preserves user-owned fields (`ownerId`, native `reviewsCount`, `isVerified`, `isFeatured`)
        - Stores pre-update snapshots for targeted rollback
```

### Legacy Scraper Separation
- **`crawl-data.js`**: **RETIRED** (fails closed on execution; `deleteMany({})` and synthetic rating/coordinate fabrication removed).
- **`crawl_shopeefood.py`**: Refactored to **export raw JSON snapshots only** (`--out <path>`). Never connects to MongoDB and never executes `delete_many({})`.

---

## 2. Environment Configuration

Load local Docker test credentials from `.env.docker.local` (never commit `.env*` files):

- `CORE_DB_NAME=gastro_core_test`
- `MONGODB_URI_CORE=mongodb://<CORE_DB_USER>:<CORE_DB_PASSWORD>@mongo-test:27017/gastro_core_test?authSource=gastro_core_test`
- `GASTROWISE_ALLOW_LOCAL_INGESTION=true` (required **only** for `--apply`, `--rollback`, `--recover`, or `--ensure-indexes`)

Fail-closed guards in `libs/shared/src/ingestion/ingestion.connection.ts`:
- Blocks any `mongodb+srv://` or remote Atlas host unless explicit override safeguards are satisfied.
- Restricts `dbName` to `APPROVED_INGESTION_DB_NAME` (`gastro_core_test`).
- Redacts all credentials in logs (`targetUriRedacted`).

---

## 3. How to Run Dry-Run (Default Safe Mode)

Dry-run validates, normalizes, checks duplicates against `gastro_core_test`, and prints a full JSON quality report **without writing to MongoDB**:

```bash
set -a && source .env.docker.local && set +a

docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
  -v "$PWD":/work -w /work \
  -e CORE_DB_NAME=gastro_core_test \
  -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
  node:24-alpine \
  npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts \
    --file=scripts/ingestion/fixtures/sample_shopeefood_raw.json \
    --dry-run
```

---

## 4. How to Run Local Ingestion (`--apply`)

1. **Preflight unique indexes** (optional check):
   ```bash
   docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
     -v "$PWD":/work -w /work \
     -e CORE_DB_NAME=gastro_core_test \
     -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
     node:24-alpine \
     npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts --preflight-indexes
   ```

2. **Apply restaurant ingestion** (`GASTROWISE_ALLOW_LOCAL_INGESTION=true` required):
   ```bash
   docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
     -v "$PWD":/work -w /work \
     -e CORE_DB_NAME=gastro_core_test \
     -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
     -e GASTROWISE_ALLOW_LOCAL_INGESTION=true \
     node:24-alpine \
     npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts \
       --file=scripts/ingestion/fixtures/sample_shopeefood_raw.json \
       --batch-id=foody-local-batch-001 \
       --apply
   ```

3. **Apply combined restaurant + menu dish ingestion** (`scripts/ingestion/ingest-food-dataset.ts`):
   ```bash
   docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
     -v "$PWD":/work -w /work \
     -e CORE_DB_NAME=gastro_core_test \
     -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
     -e GASTROWISE_ALLOW_LOCAL_INGESTION=true \
     node:24-alpine \
     npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest-food-dataset.ts \
       --file=scripts/ingestion/fixtures/sample_shopeefood_food_dataset.json \
       --source=shopeefood \
       --batch-id=food-dataset-001 \
       --apply
   ```

---

## 5. Data Mapping (Foody Raw → Core `restaurants`)

| Foody Raw Field | Core `restaurants` Field | Normalization & Semantic Rule |
|---|---|---|
| `RestaurantID` | `externalSourceId` (+ `externalSource: 'foody_shopeefood'`) | Deterministic string identity for idempotent upsert |
| `Name` | `tenQuan` | Trimmed string; record rejected if empty |
| `Address`, `District`, `CityID` | `diaChi`, `cityId` | Whitespace normalized; `CityID: 217` maps to `hcmc` |
| `Latitude`, `Longtitude` | `lat`, `lon`, `location` | GeoJSON `[lon, lat]`; invalid or `[0, 0]` sets `location: null` |
| `AvgRating` | `rawRating`, `diemTrungBinh` | `ratingScale: '10_point'`, normalized to `[0, 5]` |
| `AvgPointList` | `diemViTri`, `diemGiaCa`, `diemChatLuong`, `diemPhucVu`, `diemKhongGian` | Extracted from Foody's 5 subscore entries |
| `TotalReview` | `foodyReviewsCount` | Native `reviewsCount` stays `0` on newly imported rows |
| `PriceMin`, `PriceMax` | `giaCa` | Formatted VND range when positive; empty if `0`/missing |
| `OpeningTime` | `gioMoCua` | Formatted `"HH:MM - HH:MM"`; empty if missing |
| `Cuisines`, `LstCategory`, `tags` | `tags` | Deduplicated comma-separated string |
| `PictureModel.ImageUrl` | `avatarUrl` | Validated HTTP(S) URL |
| `MicrositeUrl`, `ResUrlRewrite` | `urlGoc`, `slug` | Canonical Foody URL and URL-safe slug |

---

## 6. Validation & Data Quality Reports

Every execution emits a structured JSON report containing:
- `batchId`, `mode`, `source`, `targetDb`, `targetUriRedacted`, `checksumSha256`
- `metrics`: `raw_scraped_count`, `valid_record_count`, `inserted_count`, `matched_count`, `updated_count`, `rejected_count`, `duplicate_count`, `invalid_or_missing_coords_count`, `rating_10pt_explicit_count`, `rating_unrated_zero_count`, `rating_ambiguous_count`, `missing_tags_count`, `missing_price_count`, `missing_address_count`
- `validationErrors` & `warnings` with `recordIndex`, `field`, `errorCode`, `reason`, `severity`, `sourceId`
- `dataQualityReport` summarizing duplicate candidates, missing/invalid field counts, and rejected samples

---

## 7. Rollback Procedures

Every `--apply` batch records inserted document IDs and pre-update snapshots in `ingestion_batches`.

1. **Preview rollback (`--dry-run`):**
   ```bash
   docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
     -v "$PWD":/work -w /work \
     -e CORE_DB_NAME=gastro_core_test \
     -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
     node:24-alpine \
     npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts \
       --rollback-batch=foody-local-batch-001 \
       --dry-run
   ```

2. **Execute targeted batch rollback:**
   ```bash
   docker run --rm --network kltn-123-gastrowise-be_gastrowise_network \
     -v "$PWD":/work -w /work \
     -e CORE_DB_NAME=gastro_core_test \
     -e MONGODB_URI_CORE="mongodb://${CORE_DB_USER}:${CORE_DB_PASSWORD}@mongo-test:27017/gastro_core_test?authSource=gastro_core_test" \
     -e GASTROWISE_ALLOW_LOCAL_INGESTION=true \
     node:24-alpine \
     npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts \
       --rollback-batch=foody-local-batch-001 \
       --apply
   ```

Rollback removes only unmodified newly-inserted records from that batch and restores previous fields on updated documents, preserving user-owned records (`ownerId`, `reviewsCount > 0`).

---

## 8. Operational Safety Checklist

- Never execute `deleteMany({})` or `delete_many({})` against any database.
- Never connect ingestion scripts to MongoDB Atlas or production clusters without explicit change approval.
- Never bypass CAPTCHA, Cloudflare, or upstream anti-bot protections.
- Always run `--dry-run` and inspect `validationErrors` before running `--apply`.
- Never commit `.env*` files, raw credentials, or unredacted connection strings.
