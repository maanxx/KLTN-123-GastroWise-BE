# M10.2.7 — Full Cluster01 Archive Inventory

- **Date:** 2026-12-03
- **Source Archive:** `temp/source/Cluster01.archive.gz`
- **Archive SHA-256:** `bcbb69d6f5652001be1d7a1d1a06eb7d701a58de1fae377a9742cd679ce1e43d`
- **Extraction Environment:** Ephemeral local `mongo:7.0` container with `--network none` (zero Atlas or remote connections; zero PII dumped).

---

## 1. Complete Namespace & Collection Inventory (3 Databases, 18 Collections)

| # | Namespace | Docs | Data Size (B) | Avg Obj (B) | Sensitivity | Decision | Rationale |
|---|---|---|---|---|---|---|---|
| 1 | `gastrowise.restaurants` | **178** | 133,145 | 748 | Business / Public | **NORMALIZE** (Done M10.2.4/M10.2.5) | 178 real Foody restaurants; already normalized & imported into `gastro_core_test` as `closed` + `requiresManualReview: true`. |
| 2 | `gastrowise.reviews` | **761** | 479,542 | 630 | Mixed External/User | **NORMALIZE** (M10.2.7) | 760 external Foody reviews (10-pt) + 1 legacy native-shaped review (5-pt, no `userId`). Target dedicated `external_reviews` collection (never mix into native `reviews`). |
| 3 | `gastrowise.menu_items` | **0** | 0 | 0 | Business / Public | **DEFER** | 0 documents in archive; separate menu/dish acquisition required. |
| 4 | `gastrowise.contacts` | **4** | 1,455 | 363 | **PII / Private** | **EXCLUDE** | Contains `name`, `phone`, `email`, `message` (contact form submissions). |
| 5 | `gastrowise.itineraries` | **2** | 1,835 | 917 | **Private User Data** | **REQUIRES_OWNER_APPROVAL** (Excluded) | Private user trip plans (`user_id`, `prompt`, `stops`); both `user_id`s are orphan (`0/2` match `gastrowise.users`). |
| 6 | `gastrowise.users` | **2** | 1,203 | 601 | **PII / Credentials** | **EXCLUDE** | Contains `email`, `password` hash, `phone`, `resetOtp`. |
| 7 | `gastrowise.taste_dna_profiles` | **0** | 0 | 0 | User Profile | **EXCLUDE** | Empty collection (`0` documents). |
| 8 | `gastrowise.user_interactions` | **0** | 0 | 0 | User Telemetry | **EXCLUDE** | Empty collection (`0` documents). |
| 9 | `sample_mflix.Sample` | **0** | 0 | 0 | Sample Data | **EXCLUDE** | Empty MongoDB sample collection. |
| 10 | `sample_mflix.comments` | **41,079** | 11,686,292 | 284 | Sample Data (emails) | **EXCLUDE** | MongoDB Atlas `sample_mflix` dataset (unrelated to GastroWise). |
| 11 | `sample_mflix.embedded_movies` | **3,483** | 75,388,777 | 21,644 | Sample Data | **EXCLUDE** | MongoDB Atlas `sample_mflix` dataset. |
| 12 | `sample_mflix.movies` | **21,349** | 34,119,032 | 1,598 | Sample Data | **EXCLUDE** | MongoDB Atlas `sample_mflix` dataset. |
| 13 | `sample_mflix.sessions` | **1** | 540 | 540 | Sample Auth | **EXCLUDE** | MongoDB Atlas `sample_mflix` JWT session. |
| 14 | `sample_mflix.theaters` | **1,564** | 349,831 | 223 | Sample Data | **EXCLUDE** | MongoDB Atlas `sample_mflix` dataset. |
| 15 | `sample_mflix.users` | **185** | 29,568 | 159 | Sample PII | **EXCLUDE** | MongoDB Atlas `sample_mflix` sample users. |
| 16 | `test.restaurants` | **0** | 0 | 0 | Test Scratch | **EXCLUDE** | Empty collection (`0` documents). |
| 17 | `test.reviews` | **0** | 0 | 0 | Test Scratch | **EXCLUDE** | Empty collection (`0` documents). |
| 18 | `test.users` | **1** | 372 | 372 | **PII / Credentials** | **EXCLUDE** | Test user record with `email`, `password`, `phone`. |

---

## 2. Schema & Field Summary for Eligible `gastrowise` Collections

### `gastrowise.restaurants` (178 docs)
- **Fields (25):** `_id` (ObjectId, 178), `restaurantId` (string, 178, unique), `tenQuan` (string, 178), `diaChi` (string, 178), `quan` (string, 178), `khuVuc` (string/null, 100 non-null / 78 null), `thanhPho` (string, 178), `diemTrungBinh` (double, 178), `reviewsCount` (int, 178), `lat` (double, 178), `lon` (double, 178), `giaMin` (double, 178), `giaMax` (double, 178), `priceRange` (string, 178; 60 empty), `openingTime` (string, 178; 1 empty), `cuisines` (array, 178), `tags` (string, 178), `slug` (string, 178, unique), `urlGoc` (string, 178, unique), `avatarUrl` (string, 178), `contactPhone` (string, 178; 176 empty), `location` (object GeoJSON Point, 178), `updatedAt` (date, 178), `isFeatured` (bool, 1), `isVerified` (bool, 1).
- **Status:** Normalized & verified in M10.2.4 / M10.2.5 (`status: 'closed'`, `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'`).

### `gastrowise.reviews` (761 docs)
- **Fields (17):** `_id` (ObjectId, 761, unique), `restaurantId` (ObjectId, 761 — **100% match `gastrowise.restaurants._id`**), `userId` (string, 760; missing on 1 native-shaped record), `userName` (string, 761), `rating` (double `[1.0..10.0]`, 760), `comment` (string, 760), `diemReview` (int `5`, 1), `noiDung` (string, 1), `aiSentimentLabel` (string, 1), `aiSentimentScore` (double, 1), `images` (array, 761), `likes` (int, 761), `createdAt` (date, 761), `updatedAt` (date, 761), `__v` (int, 761), `isFeatured` (bool, 1), `status` (string `'active'`, 1).
- **Duplicates:** `34` repeated `(restaurantId, userId)` pairs (same external Foody user reviewing same restaurant multiple times), `1` exact duplicate `(restaurantId, comment)`.

### `gastrowise.menu_items` (0 docs)
- Empty collection (`0` documents). No menu, dish, or food-category collections exist in `Cluster01.archive.gz`.

---

## 3. Cross-Collection Reference Integrity Summary

| Relationship | Total Checked | Valid References | Orphan / Missing | Notes |
|---|---|---|---|---|
| `gastrowise.reviews.restaurantId` → `gastrowise.restaurants._id` | 761 | **761** | **0** | 100% of reviews link to the 178 normalized restaurants. |
| `gastrowise.menu_items.restaurantId` → `gastrowise.restaurants._id` | 0 | 0 | 0 | Collection empty (`0` docs). |
| `gastrowise.itineraries.user_id` → `gastrowise.users._id` | 2 | 0 | **2** | Excluded private collection; both `user_id` values have no matching user in `gastrowise.users`. |
| `gastrowise.itineraries.stops[].restaurant_id` → `gastrowise.restaurants` | 4 | 2 | 2 | Excluded private collection; 2 stops match, 2 missing/null. |
