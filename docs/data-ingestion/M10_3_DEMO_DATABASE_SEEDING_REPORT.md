# M10.3 — Complete Demo Database Seeding & Atlas Readiness Report

- **Date:** 2026-12-03
- **Repository:** `maanxx/KLTN-123-GastroWise-BE`
- **Branch:** `feature/m10-3-demo-database-seeding` (from `main`)
- **Atlas Writes Executed:** **ZERO** (Atlas Cluster01 was **not** modified; local validation executed against `gastro_core_test` & `gastro_planning_test` first).

---

## 1. Database Collection Audit (Local Baseline Before Seeding)

| Database | Collection | Existing Docs | Status | Required Action |
|---|---|---:|---|---|
| `gastro_core_test` | `restaurants` | **181** (178 Cluster01 `closed` + 3 test) | Insufficient `open` demo restaurants | Seed **30** `isDemo: true`, `status: 'open'` Vietnamese restaurants (preserve 178 real records) |
| `gastro_core_test` | `menu_items` | **6** | Insufficient | Seed **120** Vietnamese dishes (4 per demo restaurant) |
| `gastro_core_test` | `users` | **5** | Insufficient | Seed **12** synthetic demo user accounts (`@gastrowise.demo`) |
| `gastro_core_test` | `reviews` | **0** | Empty | Seed **120** Vietnamese demo reviews (`uniq_user_restaurant_review` compliant) |
| `gastro_core_test` | `favoritecollections` | **0** | Empty | Seed **24** favorite collections (2 per demo user) |
| `gastro_core_test` | `taste_dna_profiles` | **43** | Missing profiles for demo users | Seed **12** Taste DNA profiles (1 per demo user) |
| `gastro_core_test` | `user_interactions` | **4** | Insufficient | Seed **60** interaction events (5 per demo user) |
| `gastro_core_test` | `contacts`, `chat_sessions`, `notifications` | **0** | Optional / runtime-created | No seeding required |
| `gastro_planning_test` | `itineraries` | **3** | Insufficient | Seed **12** multi-stop HCMC food itineraries (3 valid restaurant stops each) |

---

## 2. Demo Data Design & Safety Mechanisms

- **Implementation:**
  - Core generator & idempotent engine: `libs/shared/src/seeding/demo-seeder.ts`
  - CLI runner: `scripts/seeding/seed-demo.ts` (`npm run seed:demo`)
  - Unit & guard tests: `libs/shared/src/seeding/demo-seeder.spec.ts`, `scripts/seeding/seed-demo.spec.ts`
- **Idempotency, Transparency & Non-Destructive Guarantees:**
  - Uses `deterministicObjectId(namespace, key)` (SHA-256 first 12 bytes) and `$setOnInsert` upserts.
  - **Zero** `dropDatabase`, `drop`, `deleteMany`, or `truncate`.
  - **Strict Atlas Staging Allowlist:** `--env=atlas` permits **only** exact `coreDbName === 'gastro_core_staging'` and `planningDbName === 'gastro_planning_staging'`, rejecting `gastro_core`, `gastro_planning`, `gastrowise`, arbitrary DB names, swapped Core/Planning combinations, unapproved hosts, or missing `--confirm-atlas`.
  - **Demo Data Transparency:** Synthetic demo restaurants carry `isDemo: true`, `isVerified: false`, `externalSource: 'gastrowise_demo'`, and clearly synthetic `(Demo)` names; demo reviews carry `isDemo: true`, `#demo` hashtag, and `(Demo)` `userName`.
  - **Genuine Preservation Check:** `verifyDemoSeedIntegrity()` checks generated-dataset relationships only; `executeDemoSeeding()` reports `databasePreservation.status: 'not_verified'` in `dry-run` mode and performs a before/after count check of non-demo records (`isDemo: { $ne: true }`) in `apply` mode (`verified_unchanged`: `nonDemoRestaurantsBefore=181 === nonDemoRestaurantsAfter=181`, `nonDemoItinerariesBefore=3 === nonDemoItinerariesAfter=3`).

---

## 3. Local Validation & Idempotency Results

### Before / After Counts (`gastro_core_test` & `gastro_planning_test`)

| Collection | Before | Run #1 Inserted | After | Run #2 Inserted | Run #2 Skipped |
|---|---:|---:|---:|---:|---:|
| `restaurants` | 181 | **30** | **211** | 0 | 30 |
| `menu_items` | 6 | **120** | **126** | 0 | 120 |
| `users` | 5 | **12** | **17** | 0 | 12 |
| `reviews` | 0 | **120** | **120** | 0 | 120 |
| `favoritecollections` | 0 | **24** | **24** | 0 | 24 |
| `taste_dna_profiles` | 43 | **12** | **55** | 0 | 12 |
| `user_interactions` | 4 | **60** | **64** | 0 | 60 |
| `itineraries` | 3 | **12** | **15** | 0 | 12 |
| **Total Demo Records** | — | **390** | — | **0** | **390** |

- **Real Data Preservation Verified:** `restaurants` with `ingestionBatchId: "cluster01-restaurants-local-20261203"`, `status: "closed"`, `requiresManualReview: true`, `quarantineReason: "MISSING_UPSTREAM_STATUS"` = **178** (100% untouched).
- **Relationship Integrity:** All 8 integrity checks passed (`true`).

---

## 4. Live API Contract Verification (`http://localhost:8080/api/v1/...`)

All 9 endpoints returned **HTTP 200** through `gastrowise-nginx-gateway` after local seeding:
- `GET /api/v1/restaurants?limit=5` → `200`
- `GET /api/v1/restaurants/:id` → `200`
- `GET /api/v1/restaurants?search=Phở` → `200`
- `GET /api/v1/dishes?limit=5` → `200`
- `GET /api/v1/reviews/restaurant/:id` → `200`
- `POST /api/v1/auth/login` (`demo_minhanh@gastrowise.demo`) → `200`
- `GET /api/v1/favorites` → `200`
- `GET /api/v1/taste-dna/me` → `200`
- `GET /api/v1/itineraries` → `200`

---

## 5. Commands & Environment Variables

### Local Seeding (`gastro_core_test` & `gastro_planning_test`)
```bash
# Dry-run (default, zero writes)
npm run seed:demo -- --env=local --dry-run

# Apply locally
npm run seed:demo -- --env=local --apply
```

### Atlas Staging Seeding (`gastro_core_staging` & `gastro_planning_staging`, Pending Owner Approval)
Required environment variables (never commit secrets):
- `ATLAS_SEED_CORE_URI` (or `ATLAS_TRANSFER_TARGET_URI`)
- `ATLAS_SEED_PLANNING_URI` (optional if same Atlas cluster user has `readWrite` on both staging DBs)
- `ATLAS_SEED_ALLOWED_HOSTS=cluster01.3vzzq9q.mongodb.net`
- `ATLAS_SEED_CORE_DB=gastro_core_staging`
- `ATLAS_SEED_PLANNING_DB=gastro_planning_staging`

```bash
# 1. Read-only Atlas Dry-Run (required first)
npm run seed:demo -- --env=atlas --dry-run

# 2. Atlas Apply (requires explicit --confirm-atlas + owner approval + verified backup)
npm run seed:demo -- --env=atlas --apply --confirm-atlas
```

### Troubleshooting
- `bad auth : Authentication failed`: Verify DB user credentials in Atlas **Database Access** and wait ~30s for Atlas deployment.
- `Refusing Atlas write without explicit --confirm-atlas flag`: Add `--confirm-atlas` only after dry-run & backup verification.
- `Refusing forbidden Atlas database name`: Ensure `ATLAS_SEED_CORE_DB=gastro_core_staging` and `ATLAS_SEED_PLANNING_DB=gastro_planning_staging` (never `gastrowise`, `gastro_core`, or `gastro_planning`).

---

## 6. Test, Lint & Build Evidence

- **Jest** (`npx jest libs/ apps/ scripts/seeding/ --silent`): **45/45 suites passed, 348/348 tests passed**
- **ESLint:** **Passed** (0 errors, 0 warnings)
- **Typecheck (`npx tsc --noEmit`):** **0 errors** in all M10.3 seeding files (`libs/shared/src/seeding/*`, `scripts/seeding/*`); 7 pre-existing type errors exist in unrelated spec files outside M10.3.
- **Builds** (`npm run build:shared && npm run build:core && npm run build:planning`): **Passed**
- **Whitespace check** (`git diff main --check`): **Passed**
- **Atlas Confirmation:** **MongoDB Atlas was NOT modified during M10.3.**
