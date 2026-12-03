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
- **Branch Strategy:** Because PR #36 is still open, `feature/m10-2-3-real-dataset-acquisition` was branched directly from `feature/m10-2-2-controlled-data-ingestion`, and its PR targets `feature/m10-2-2-controlled-data-ingestion` with explicit dependency tracking. Neither PR was merged.

---

## 2. Source Access Status & Acquisition Methods

| Source | Status | Acquisition Method | Evidence / Blocker |
|---|---|---|---|
| **Foody (`www.foody.vn`)** | **ACQUIRED (`live_public`)** + **`authorized_capture`** | Polite HTTP GET on public listing (`https://www.foody.vn/ho-chi-minh/quan-an`) & public restaurant pages (`var initData = {...};`) with 1,200ms delay (`scripts/ingestion/acquire-foody-public.ts`), plus existing `init_data_foody.json`. | Listing returned HTTP 200 (490KB); 11 unique real HCMC restaurants parsed with zero CAPTCHA/login bypass. Personal phone/user review fields stripped. Menu `/thuc-don` pages are client-side rendered (`menuItemRecordCount: 0`). |
| **ShopeeFood (`shopeefood.vn`)** | **BLOCKED (`blocked`)** | Polite HTTP GET on public listing (`https://shopeefood.vn/ho-chi-minh/food/...`) | Returned HTTP 200 (3,058 bytes) gated by Google reCAPTCHA (`https://www.google.com/recaptcha/api.js`). Live acquisition stopped immediately in compliance with anti-bot policy. Repo `scripts/ingestion/fixtures/sample_shopeefood_*.json` are synthetic test fixtures and are **not** counted as real data. |

---

## 3. Dataset Manifests & Checksums (Local `.temp/datasets/`, Excluded from Git)

| Dataset | Mode | Records (Restaurants / Menus) | Manifest Path | SHA-256 |
|---|---|---|---|---|
| `foody_public_20261203T024643` | `live_public` | 11 restaurants / 0 menu items | `.temp/datasets/foody/manifest.json` | `fe85913e6ebb5fd3e93930f4c6c9062d27c8559680dd1c7f2ae982d4c1d4a11f` |
| `init_data_foody.json` | `authorized_capture` | 1 restaurant / 0 menu items | `init_data_foody.json` | `369c3a16e21f0f9f1dbed598472bc1a5e341ebf28732842612a01108ff5aeedd` |
| `gastrowise_real_combined_20261203` | `live_public` + `authorized_capture` | 12 restaurants / 0 menu items | `.temp/datasets/combined/manifest.json` | `32299d2ca67b56defc7402f8c3648f75dfe1bd4857837b4c17584043d620d0a7` |
| `shopeefood_blocked_20261203` | `blocked` | 0 restaurants / 0 menu items | `.temp/datasets/shopeefood/manifest.json` | `4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945` |

---

## 4. Offline Dry-Run & Data Quality Results (`scripts/ingestion/offline-dry-run.ts`)

All dry-run evaluations executed using M10.2.2's `evaluateRestaurantDataQuality` engine (`libs/shared/src/ingestion/ingestion.data-quality.ts`) with **`databaseConnected: false`**:

| Metric | Foody Live (`11`) | Foody Captured (`1`) | Combined Real (`12`) | ShopeeFood Live (`0`) |
|---|---|---|---|---|
| Raw records acquired | 11 | 1 | 12 | 0 (BLOCKED) |
| Unique restaurants | 11 | 1 | 12 | 0 |
| Unique menu items | 0 | 0 | 0 | 0 |
| Valid restaurant records | 11 | 1 | 12 | 0 |
| Rejected records | 0 | 0 | 0 | 0 |
| Missing names | 0 | 0 | 0 | 0 |
| Missing addresses | 0 | 0 | 0 | 0 |
| Missing coordinates | 0 | 0 | 0 | 0 |
| Invalid coordinates | 0 | 0 | 0 | 0 |
| Missing / zero prices | 0 | 1 | 1 | 0 |
| Missing / zero ratings | 0 | 1 | 1 | 0 |
| Ambiguous rating scales | 0 | 0 | 0 | 0 |
| Missing images | 0 | 0 | 0 | 0 |
| `IsActive: false` / `RestaurantStatus: 2` upstream | 11 (mapped `open`) | 1 | 12 | 0 |
| Intra-batch duplicate IDs | 0 | 0 | 0 | 0 |
| Cross-source possible duplicates | 0 | 0 | 0 | 0 |
| Planned inserts | 11 | 1 | 12 | 0 |
| Planned updates / skips | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Overall quality status | `PASSED` | `PASSED_WITH_WARNINGS` | `PASSED_WITH_WARNINGS` | `BLOCKED` |

---

## 5. Sanitized Sample Real Foody Record

```json
{
  "RestaurantID": 42888,
  "Name": "Hanuri - Quán Ăn Hàn Quốc - Sư Vạn Hạnh",
  "Address": "736 Sư Vạn Hạnh, P. 12",
  "District": "Quận 10",
  "CityID": 217,
  "City": "TP. HCM",
  "Latitude": 10.772088,
  "Longtitude": 106.6696668,
  "AvgRating": 7.028,
  "TotalReview": 1459,
  "PriceMin": 50000,
  "PriceMax": 110000,
  "ResUrlRewrite": "hanuri-quan-an-han-quoc",
  "MicrositeUrl": "/ho-chi-minh/hanuri-quan-an-han-quoc",
  "_provenance": {
    "source": "foody",
    "sourceUrl": "https://www.foody.vn/ho-chi-minh/hanuri-quan-an-han-quoc",
    "retrievedAt": "2026-12-03T02:46:26.856Z",
    "acquisitionMethod": "live_public_html"
  }
}
```

---

## 6. Known Blockers, Limitations & Database Safety Confirmation

1. **ShopeeFood Live Acquisition Blocked:** `shopeefood.vn` enforces Google reCAPTCHA on public listing HTML; live scraping was stopped without bypassing anti-bot controls.
2. **Menu Item Coverage (`0` live items):** Foody's `/thuc-don` pages render menu items client-side, so static HTML acquisition captured `0` menu items (no menu items were fabricated). Menu items must come from an authorized capture or future approved dataset.
3. **Database Safety Confirmation:** MongoDB Atlas (`Cluster01`, `gastro_core_staging`, `gastro_core`) and local `gastro_core_test` were **never** connected to, queried, or modified during this milestone.

---

## 7. Staging Import Readiness Decision

**Recommendation: `READY_FOR_STAGING_IMPORT` (for Foody Restaurant Catalog — 12 real validated records)**

**Condition:** Menu items (`menu_items`) are not yet populated from live sources (`0` live items) and ShopeeFood remains `BLOCKED` due to reCAPTCHA. Importing the 12 validated Foody restaurant records into `gastro_core_staging` via a dedicated staging-import milestone is safe, idempotent, and schema-compliant.
