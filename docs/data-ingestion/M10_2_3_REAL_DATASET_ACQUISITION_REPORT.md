# M10.2.3 — Real Dataset Acquisition & Staging Import Readiness Report

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-2-3-real-dataset-acquisition` (branched from `feature/m10-2-2-controlled-data-ingestion` @ `14cdcd5`)
- **Database Safety:** **NO MongoDB Atlas / Cluster01 / `gastro_core_staging` / `gastro_core_test` connections or writes were performed.** All validation and dry-run checks ran purely offline in memory.

---

## 1. PR #36 Dependency Verification

- **PR #36 URL:** `https://github.com/maanxx/KLTN-123-GastroWise-BE/pull/36`
- **PR #36 State:** `open` (`merged: false`, target base: `main`)
- **PR #36 Head Branch:** `feature/m10-2-2-controlled-data-ingestion`
- **PR #36 Head SHA:** `14cdcd5a074331578780f7830a136dd814b8194d`
- **Branch Strategy:** Because PR #36 is still open, `feature/m10-2-3-real-dataset-acquisition` remains based on `feature/m10-2-2-controlled-data-ingestion`, and PR #37 targets `feature/m10-2-2-controlled-data-ingestion` with explicit dependency tracking. Neither PR was merged.

---

## 2. Upstream Status Mapping & Core Schema Evidence

- **Core Schema (`apps/core-service/src/restaurants/schemas/restaurant.schema.ts`):** `status` enum is `['open', 'closed', 'pending']`.
- **Core Public Discovery (`apps/core-service/src/restaurants/restaurants.service.ts`):** Public queries filter `{ status: { $ne: 'closed' } }` or `{ status: 'open' }`. Because `{ status: { $ne: 'closed' } }` would expose `'pending'` records publicly, `'closed'` is the only status guaranteed to remain hidden from public discovery.
- **Ingestion Normalizer (`libs/shared/src/ingestion/ingestion.normalizer.ts` — `resolveUpstreamRestaurantStatus()` & `validateAndNormalizeRestaurantRecord()`):**
  - `IsDelete === true` → hard rejected (`DELETED_UPSTREAM_RECORD`, `candidate: null`) by `validateAndNormalizeRestaurantRecord()`.
  - `IsActive`, `RestaurantStatus`, and `status` all missing → mapped fail-closed to `'closed'` with `requiresManualReview: true`, `quarantineReason: 'MISSING_UPSTREAM_STATUS'` (never defaults to `'open'`).
  - `IsActive === false` → mapped to `'closed'` with `requiresManualReview: true`, `quarantineReason: 'UPSTREAM_INACTIVE_OR_UNVERIFIED_STATUS'` (never mapped to `'open'`).
  - Unverified `RestaurantStatus` (such as `2` without `IsActive: true`) → mapped to `'closed'` with `requiresManualReview: true`, `quarantineReason: 'UNVERIFIED_RESTAURANT_STATUS'`.
  - Unknown status strings → mapped fail-closed to `'closed'` with `requiresManualReview: true`, `quarantineReason: 'UNKNOWN_UPSTREAM_STATUS'`.
  - `IsActive === true` (with `RestaurantStatus === 1` or omitted) → mapped to `'open'`, `requiresManualReview: false`.
  - Raw upstream `IsActive`, `IsDelete`, and `RestaurantStatus` are preserved in `rawPreserved.sourceMetadata`.

---

## 3. Source Access Status & Acquisition Methods

| Source | Status | Acquisition Method | Evidence / Blocker |
|---|---|---|---|
| **Foody (`www.foody.vn`)** | **ACQUIRED (`live_public`)** + **`authorized_capture`** | Polite HTTP GET on public listing (`https://www.foody.vn/ho-chi-minh/quan-an`) & public restaurant pages (`var initData = {...};`) with 1,200ms delay (`scripts/ingestion/acquire-foody-public.ts`), plus existing `init_data_foody.json`. | Listing returned HTTP 200 (490KB); 11 unique real HCMC restaurants parsed with zero CAPTCHA/login bypass. All 12 Foody records (`11` live + `1` captured) carry `IsActive: false, IsDelete: false, RestaurantStatus: 2`, so all 12 are quarantined for manual review. Menu `/thuc-don` pages are client-side rendered (`menuItemRecordCount: 0`). |
| **ShopeeFood (`shopeefood.vn`)** | **BLOCKED (`blocked`)** | Polite HTTP GET on public listing (`https://shopeefood.vn/ho-chi-minh/food/...`) | Returned HTTP 200 (3,058 bytes) gated by Google reCAPTCHA (`https://www.google.com/recaptcha/api.js`). Live acquisition stopped immediately in compliance with anti-bot policy. Repo `scripts/ingestion/fixtures/sample_shopeefood_*.json` are synthetic test fixtures and are **not** counted as real data. |

---

## 4. Dataset Manifests & Checksums (Local `.temp/datasets/`, Excluded from Git)

| Dataset | Mode | Records (Restaurants / Menus) | Manifest Path | SHA-256 |
|---|---|---|---|---|
| `foody_public_20261203T024643` | `live_public` | 11 restaurants / 0 menu items | `.temp/datasets/foody/manifest.json` | `fe85913e6ebb5fd3e93930f4c6c9062d27c8559680dd1c7f2ae982d4c1d4a11f` |
| `init_data_foody.json` | `authorized_capture` | 1 restaurant / 0 menu items | `init_data_foody.json` | `369c3a16e21f0f9f1dbed598472bc1a5e341ebf28732842612a01108ff5aeedd` |
| `gastrowise_real_combined_20261203` | `live_public` + `authorized_capture` | 12 restaurants / 0 menu items | `.temp/datasets/combined/manifest.json` | `32299d2ca67b56defc7402f8c3648f75dfe1bd4857837b4c17584043d620d0a7` |
| `shopeefood_blocked_20261203` | `blocked` | 0 restaurants / 0 menu items | `.temp/datasets/shopeefood/manifest.json` | `4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945` |

---

## 5. Offline Dry-Run & Data Quality Results (`scripts/ingestion/offline-dry-run.ts`)

All dry-run evaluations executed using M10.2.2's `evaluateRestaurantDataQuality` engine with **`databaseConnected: false`** and raw-record missing-field counting:

| Metric | Foody Live (`11`) | Foody Captured (`1`) | Combined Real (`12`) | ShopeeFood Live (`0`) |
|---|---|---|---|---|
| Raw records acquired | 11 | 1 | 12 | 0 (BLOCKED) |
| Unique restaurants | 11 | 1 | 12 | 0 |
| Unique menu items | 0 | 0 | 0 | 0 |
| Valid restaurant records | 11 | 1 | 12 | 0 |
| Active / importable records (`open`) | 0 | 0 | 0 | 0 |
| Quarantined records (`IsActive: false` / unverified status) | 11 | 1 | 12 | 0 |
| Rejected records | 0 | 0 | 0 | 0 |
| Missing names (raw) | 0 | 0 | 0 | 0 |
| Missing addresses (raw) | 0 | 0 | 0 | 0 |
| Missing coordinates (raw) | 0 | 0 | 0 | 0 |
| Invalid coordinates (raw) | 0 | 0 | 0 | 0 |
| Missing / zero prices (raw) | 0 | 1 | 1 | 0 |
| Missing / zero ratings (raw) | 0 | 1 | 1 | 0 |
| Ambiguous rating scales | 0 | 0 | 0 | 0 |
| Missing images (raw) | 0 | 0 | 0 | 0 |
| Intra-batch duplicate IDs | 0 | 0 | 0 | 0 |
| Cross-source possible duplicates | 0 | 0 | 0 | 0 |
| Planned inserts (active only) | 0 | 0 | 0 | 0 |
| Planned updates / skips | 0 / 11 | 0 / 1 | 0 / 12 | 0 / 0 |
| Overall quality status | `PASSED_WITH_WARNINGS` | `PASSED_WITH_WARNINGS` | `PASSED_WITH_WARNINGS` | `BLOCKED` |

---

## 6. Known Blockers, Limitations & Database Safety Confirmation

1. **Upstream Status Verification Required:** All 12 real Foody records have `IsActive: false` and `RestaurantStatus: 2`. Because Foody's internal meaning of `IsActive: false` + `RestaurantStatus: 2` cannot be verified without upstream documentation, all 12 records are quarantined as `closed` (`requiresManualReview: true`) and excluded from `plannedInserts` (`0`).
2. **ShopeeFood Live Acquisition Blocked:** `shopeefood.vn` enforces Google reCAPTCHA on public listing HTML; live scraping was stopped without bypassing anti-bot controls.
3. **Menu Item Coverage (`0` live items):** Foody's `/thuc-don` pages render menu items client-side, so static HTML acquisition captured `0` menu items (no menu items were fabricated).
4. **Database Safety Confirmation:** MongoDB Atlas (`Cluster01`, `gastro_core_staging`, `gastro_core`) and local `gastro_core_test` were **never** connected to, queried, or modified during this milestone.

---

## 7. Staging Import Readiness Decision

**Recommendation: `NOT_READY`**

- **Reason:**
  1. `activeImportableCount = 0` (`plannedInserts = 0`) because all 12 acquired Foody records carry `IsActive: false` and `RestaurantStatus: 2` and require manual verification/approval before becoming publicly discoverable.
  2. `menu_items = 0` from live sources.
  3. ShopeeFood remains `BLOCKED` by Google reCAPTCHA.
- **Required Before Staging Import:** Human review/confirmation of the 12 quarantined Foody records (`IsActive: false, RestaurantStatus: 2`) and authorized menu dataset acquisition.
