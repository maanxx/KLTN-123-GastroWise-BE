# Manual Import Runbook — Cluster01 Normalized Dataset → Atlas Staging

- **Target Cluster:** `cluster01.adts0oq.mongodb.net`
- **Target Database:** `gastro_core_staging` (**NEVER** `gastrowise`, `gastro_core`, or `gastro_planning`)
- **Target Collections (in import order):**
  1. `gastro_core_staging.restaurants` (178 documents)
  2. `gastro_core_staging.external_reviews` (760 documents — **separate** from native `reviews`)
- **Current Status:** **PREPARED & VALIDATED OFFLINE; DO NOT EXECUTE UNTIL OWNER CREATES BACKUP AND APPROVES IMPORT.**

---

## 1. Source Artifacts (Verified Offline)

| Artifact Path (Git-ignored) | Format | Verified Count | Target Collection |
|---|---|---|---|
| `.temp/normalized/cluster01/restaurants.normalized.json` | JSON Array | **178** | `gastro_core_staging.restaurants` |
| `.temp/normalized/cluster01/reviews.normalized.json` | JSON Array | **760** | `gastro_core_staging.external_reviews` |

Verified invariants:
- All 178 restaurants have `status: "closed"`, `requiresManualReview: true`, `quarantineReason: "MISSING_UPSTREAM_STATUS"`, `reviewsCount: 0`, `isVerified: false`, `isFeatured: false`, unique `(externalSource, externalSourceId)`.
- All 760 external reviews have `status: "quarantined"`, `requiresManualReview: true`, `nativeUserId: null`, unique `(externalSource, externalSourceReviewId)`, and 100% link to the 178 restaurants via `restaurantExternalSourceId`.

---

## 2. Pre-Import Mandatory Gates

1. **External Backup (Outside Git Repo):**
   ```bash
   mkdir -p ~/gastrowise-backups/m10-2-9
   mongodump \
     --uri="${ATLAS_TRANSFER_TARGET_URI}" \
     --db="gastro_core_staging" \
     --archive="$HOME/gastrowise-backups/m10-2-9/pre_import_gastro_core_staging_$(date +%Y%m%dT%H%M%S).archive.gz" \
     --gzip
   ```
   Verify SHA-256 and test-restore into an ephemeral `--network none` `mongo:7.0` container.
2. **Read-Only Dry-Run:**
   Run `scripts/ingestion/prepare-atlas-transfer.ts` with `ATLAS_TRANSFER_TARGET_URI`, `ATLAS_TRANSFER_ALLOWED_HOSTS=cluster01.adts0oq.mongodb.net`, `ATLAS_TRANSFER_TARGET_DB=gastro_core_staging` and confirm `conflictCount === 0`.
3. **Ensure Unique Indexes Before Upsert:**
   - On `gastro_core_staging.restaurants`:
     `{ externalSource: 1, externalSourceId: 1 }` (partial filter `{ externalSource: { $type: "string" }, externalSourceId: { $type: "string" } }`)
   - On `gastro_core_staging.external_reviews`:
     `{ externalSource: 1, externalSourceReviewId: 1 }` (`unique: true`)

---

## 3. Option A — Import via `mongoimport` (Recommended / Idempotent)

Import **in order** (`restaurants` first, then `external_reviews`):

```bash
# Step 1: Import 178 quarantined restaurants (idempotent upsert)
mongoimport \
  --uri="${ATLAS_TRANSFER_TARGET_URI}" \
  --db="gastro_core_staging" \
  --collection="restaurants" \
  --type=json \
  --jsonArray \
  --mode=upsert \
  --upsertFields="externalSource,externalSourceId" \
  --file=".temp/normalized/cluster01/restaurants.normalized.json"

# Step 2: Import 760 quarantined external reviews (idempotent upsert)
mongoimport \
  --uri="${ATLAS_TRANSFER_TARGET_URI}" \
  --db="gastro_core_staging" \
  --collection="external_reviews" \
  --type=json \
  --jsonArray \
  --mode=upsert \
  --upsertFields="externalSource,externalSourceReviewId" \
  --file=".temp/normalized/cluster01/reviews.normalized.json"
```

---

## 4. Option B — Import via MongoDB Compass

1. **Connect:** Paste the staging SRV URI (`mongodb+srv://<user>:<password>@cluster01.adts0oq.mongodb.net/gastro_core_staging?authSource=admin`) into MongoDB Compass.
2. **Verify Target:** Confirm the active database is `gastro_core_staging` (never `gastrowise` or `gastro_core`).
3. **Import Restaurants First:**
   - Select `gastro_core_staging` → collection `restaurants`.
   - Click **Add Data → Import JSON or CSV file** → select `.temp/normalized/cluster01/restaurants.normalized.json` (JSON).
   - Confirm **178** documents imported. *(Note: Compass Import does not upsert by `externalSourceId`; only use Compass if the collection has 0 matching records, otherwise use `mongoimport --mode=upsert`.)*
4. **Import External Reviews Second:**
   - Select `gastro_core_staging` → collection `external_reviews` (create if absent).
   - Click **Add Data → Import JSON or CSV file** → select `.temp/normalized/cluster01/reviews.normalized.json` (JSON).
   - Confirm **760** documents imported.

---

## 5. Post-Import Verification Queries (`mongosh`)

```javascript
use gastro_core_staging;

// 1. Restaurants count & quarantine check (must be 178 closed, 0 open)
db.restaurants.countDocuments({ ingestionBatchId: "cluster01_gastrowise_restaurants_20261203" }); // expect 178
db.restaurants.countDocuments({
  ingestionBatchId: "cluster01_gastrowise_restaurants_20261203",
  status: "closed",
  requiresManualReview: true,
  quarantineReason: "MISSING_UPSTREAM_STATUS",
  reviewsCount: 0
}); // expect 178
db.restaurants.countDocuments({
  ingestionBatchId: "cluster01_gastrowise_restaurants_20261203",
  status: "open"
}); // expect 0

// 2. External reviews count & quarantine check (must be 760 quarantined)
db.external_reviews.countDocuments({ ingestionBatchId: "cluster01_reviews_20261203" }); // expect 760
db.external_reviews.countDocuments({
  ingestionBatchId: "cluster01_reviews_20261203",
  status: "quarantined",
  requiresManualReview: true,
  nativeUserId: null
}); // expect 760
```

---

## 6. Duplicate Handling & Targeted Rollback

- **Idempotent Reruns:** `mongoimport --mode=upsert --upsertFields=...` matches existing `(externalSource, externalSourceId)` and `(externalSource, externalSourceReviewId)` without creating duplicates.
- **Targeted Batch Rollback (NEVER run `deleteMany({})`):**
  ```javascript
  use gastro_core_staging;
  db.external_reviews.deleteMany({ ingestionBatchId: "cluster01_reviews_20261203" });
  db.restaurants.deleteMany({ ingestionBatchId: "cluster01_gastrowise_restaurants_20261203" });
  ```
  Or restore the pre-import `mongodump` archive created in Section 2.
