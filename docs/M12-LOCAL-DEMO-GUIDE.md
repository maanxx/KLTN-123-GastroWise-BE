# GastroWise — M12.0 Full-Stack Local Demo Startup Guide

> **Scope:** Unified local startup, environment configuration, health-check procedures, and graduation-project demo runbook covering all four GastroWise applications (`Backend + AI`, `Web User`, `Web Admin`, and `Mobile`).
>
> **Safety Rules:** Local Docker MongoDB only (`gastro_core_test`, `gastro_planning_test`). Never connect to MongoDB Atlas, never run production migrations, never run `docker compose down -v`, never scrape live ShopeeFood, and never commit `.env*` secret files.

---

## 1. Local Architecture & Port Map

```text
┌─────────────────────────┐  ┌─────────────────────────┐  ┌──────────────────────────┐
│ Web User (Next.js 14)   │  │ Web Admin (Next.js 15)  │  │ Mobile (Expo / RN)       │
│ http://localhost:3000   │  │ http://localhost:3002   │  │ Metro :8081 / Device LAN │
└───────────┬─────────────┘  └───────────┬─────────────┘  └────────────┬─────────────┘
            │                            │                             │
            └────────────────────────────┼─────────────────────────────┘
                                         ▼
                    ┌────────────────────────────────────────┐
                    │  Nginx API Gateway (ONLY host port)    │
                    │  http://localhost:8080  (/api/v1/*)    │
                    └───────────┬────────────────┬───────────┘
                                │                │  (Private Docker network)
                    ┌───────────▼──────┐  ┌──────▼─────────────┐
                    │ Core Service     │◄─┤ Planning Service   │
                    │ internal :3001   │  │ internal :3003     │
                    └─────────┬────────┘  └──────────┬─────────┘
                              │                      │
                              ▼                      ▼
                    ┌────────────────────────────────────────┐
                    │ FastAPI AI Service (internal :5000)    │
                    │ MongoDB 7.0 SCRAM (internal :27017)    │
                    │  • gastro_core_test                    │
                    │  • gastro_planning_test                │
                    └────────────────────────────────────────┘
```

| Application | Repository Folder | Local Port | Connects To |
| :--- | :--- | :---: | :--- |
| **Backend + AI + MongoDB** | `KLTN-123-GastroWise-BE` (+ `../KLTN-123-GastroWise-AI`) | `8080` (Nginx Gateway only) | Internal Docker bridge (`gastrowise_network`) |
| **Web User** | `KLTN-123-GastroWise-FE` | `3000` | `http://localhost:8080/api/v1` |
| **Web Admin** | `KLTN-123-GastroWise-Admin-FE` | `3002` | `http://localhost:8080/api/v1` |
| **Mobile (Expo)** | `KLTN-123-GastroWise-Mobile` | `8081` (Metro) | `127.0.0.1:8080/api/v1` (iOS Sim), `10.0.2.2:8080/api/v1` (Android Emu), `<LAN_IP>:8080/api/v1` (Device) |

---

## 2. Prerequisites

- **Docker Desktop** (Engine running, Docker Compose v2+)
- **Node.js 24+** (`node -v`) & **npm**
- **All 5 repositories** cloned side-by-side under one parent directory (`Gastrowise/`):
  - `KLTN-123-GastroWise-BE`
  - `KLTN-123-GastroWise-AI`
  - `KLTN-123-GastroWise-FE`
  - `KLTN-123-GastroWise-Admin-FE`
  - `KLTN-123-GastroWise-Mobile`

---

## 3. Exact Environment Variable Examples (All 4 Applications)

### 3.1 Backend (`KLTN-123-GastroWise-BE/.env.docker.local` — gitignored)

Copy `.env.example` to `.env.docker.local`, remove any `mongodb+srv://` lines, and set **local-only** credentials:

```dotenv
# Isolated local databases (never point to Atlas/production)
CORE_DB_NAME_STAGING=gastro_core_test
PLANNING_DB_NAME_STAGING=gastro_planning_test
AI_MONGODB_DB_NAME=gastro_core_test
MONGODB_DB_NAME=gastro_core_test

# Local-only MongoDB SCRAM accounts (CORE_DB_USER and AI_DB_USER must be distinct)
MONGODB_ROOT_USERNAME=local_root_admin
MONGODB_ROOT_PASSWORD=<generate-local-only-password>
CORE_DB_USER=local_core_rw
CORE_DB_PASSWORD=<generate-local-only-password>
PLANNING_DB_USER=local_planning_rw
PLANNING_DB_PASSWORD=<generate-local-only-password>
AI_DB_USER=local_ai_ro
AI_DB_PASSWORD=<generate-local-only-password>

# Local-only auth & internal mesh secrets
JWT_SECRET=<generate-local-only-32char-secret>
INTERNAL_SERVICE_KEY=<generate-local-only-32char-secret>
INTERNAL_AI_KEY=<generate-local-only-32char-secret>

# Public Gateway URL & local OAuth placeholders
PUBLIC_GATEWAY_URL=http://localhost:8080
FRONTEND_URL=http://localhost:3000
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3002,http://localhost:8080,http://localhost:8081,http://localhost:19006
GOOGLE_CLIENT_ID=local-demo-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=local-demo-client-secret
```

### 3.2 Web User (`KLTN-123-GastroWise-FE/.env.local` — gitignored)

> **Important M12.0 Finding:** Until FE SSR components are unified onto `NEXT_PUBLIC_API_GATEWAY_URL`, you **MUST** set **both** `NEXT_PUBLIC_API_GATEWAY_URL` and `NEXT_PUBLIC_API_URL` to `http://localhost:8080/api/v1` so both client Axios calls and SSR homepage/explore `fetch()` calls route through the Nginx Gateway!

```dotenv
# Required by all client Axios instances & OAuth links
NEXT_PUBLIC_API_GATEWAY_URL=http://localhost:8080/api/v1

# Required by current SSR components (AllRestaurantsSSR, FeaturedRestaurantsSSR, PersonalizedRecommendationsSSR)
NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1

NEXT_PUBLIC_APP_NAME=GastroWise
```

### 3.3 Web Admin (`KLTN-123-GastroWise-Admin-FE/.env.local` — gitignored)

```dotenv
# Route all Admin requests (Core + Planning /itineraries/all) through Nginx API Gateway
NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1
NEXT_PUBLIC_AUTH_SERVICE_URL=http://localhost:8080/api/v1
NEXT_PUBLIC_RESTAURANT_SERVICE_URL=http://localhost:8080/api/v1
```

### 3.4 Mobile (`KLTN-123-GastroWise-Mobile/.env` — gitignored)

Choose **one** URL matching your test target (always use port `8080` + `/api/v1`, never `:3001`):

```dotenv
# iOS Simulator:
EXPO_PUBLIC_API_URL=http://127.0.0.1:8080/api/v1

# Android Emulator:
# EXPO_PUBLIC_API_URL=http://10.0.2.2:8080/api/v1

# Physical Mobile Device on same Wi-Fi LAN (find IP via `ipconfig getifaddr en0` on macOS):
# EXPO_PUBLIC_API_URL=http://<HOST_LAN_IP>:8080/api/v1
```

---

## 4. Startup Order & Commands

Always start the **Backend Docker stack first** and confirm all 5 containers are healthy before starting the frontend apps.

### Step 1 — Start Backend + AI + MongoDB (Terminal 1)

```bash
cd /Users/thin/Developer/Gastrowise/KLTN-123-GastroWise-BE

# 1. Verify Compose safety & syntax
docker compose --env-file .env.docker.local config -q

# 2. Build and start all 5 local containers (waits until healthy)
docker compose --env-file .env.docker.local up -d --build --wait

# 3. Confirm all 5 containers are Up (healthy) and only port 8080 is published
docker compose --env-file .env.docker.local ps
```

### Step 2 — Start Web User on `:3000` (Terminal 2)

```bash
cd /Users/thin/Developer/Gastrowise/KLTN-123-GastroWise-FE
npm ci   # first time only
npm run dev
# Open: http://localhost:3000
```

### Step 3 — Start Web Admin on `:3002` (Terminal 3)

```bash
cd /Users/thin/Developer/Gastrowise/KLTN-123-GastroWise-Admin-FE
npm ci   # uses repo .npmrc (legacy-peer-deps=true) on first run
npm run dev
# Open: http://localhost:3002
# Note: for production preview, run `npx next start -p 3002` (not `npm start`, which defaults to :3000)
```

### Step 4 — Start Mobile Expo on `:8081` (Terminal 4)

```bash
cd /Users/thin/Developer/Gastrowise/KLTN-123-GastroWise-Mobile
npm ci   # first time only
npx expo start --clear
# Press `i` for iOS Simulator, `a` for Android Emulator, or scan QR with Expo Go on LAN
```

---

## 5. Health-Check & Pre-Demo Verification Procedures

Run these checks before starting the live demonstration:

```bash
cd /Users/thin/Developer/Gastrowise/KLTN-123-GastroWise-BE

# 1. Gateway health + Correlation ID
curl -sS -i -H "X-Correlation-Id: m12-demo-check" http://127.0.0.1:8080/health

# 2. Internal service readiness (inside Docker network)
docker exec gastrowise-core-service wget -qO- http://127.0.0.1:3001/health/ready
docker exec gastrowise-planning-service wget -qO- http://127.0.0.1:3003/health/ready
docker exec gastrowise-ai-service curl -sf http://127.0.0.1:5000/

# 3. Verify CORS for both Web User (:3000) and Web Admin (:3002)
curl -sS -D - -o /dev/null -H "Origin: http://localhost:3000" "http://127.0.0.1:8080/api/v1/restaurants?page=1&limit=1" | grep -iE "HTTP/|Access-Control-Allow-Origin|Vary"
curl -sS -D - -o /dev/null -H "Origin: http://localhost:3002" "http://127.0.0.1:8080/api/v1/restaurants?page=1&limit=1" | grep -iE "HTTP/|Access-Control-Allow-Origin|Vary"

# 4. Run full automated Gateway E2E verification (ephemeral test users auto-cleaned)
npm run test:e2e:safety
npm run test:e2e:smoke:safety
E2E_CHECK_DOCKER=true npm run test:e2e:frontend
SMOKE_CHECK_DOCKER=true npm run test:e2e:smoke
E2E_CHECK_DOCKER=true npm run test:e2e:itinerary
```

---

## 6. Known Pre-Demo Client Blockers & Temporary Demo Precautions

Until the follow-up PRs fix the P0/P1 client issues cataloged in [M12-FULLSTACK-INTEGRATION-AUDIT.md](./M12-FULLSTACK-INTEGRATION-AUDIT.md), keep these demo precautions in mind:

1. **Web User (`:3000`):**
   - Always check **"Remember me"** at login (`rememberMe=true`) until `axiosClient.ts` reads `sessionStorage`.
   - Avoid clicking **Facebook Login** (not implemented, `404`), **GastroBot** / **Navbar Image Search modal** (hardcoded `127.0.0.1:5000` — use `/ai-nutri` instead for Gateway image search).
   - Ensure both `NEXT_PUBLIC_API_GATEWAY_URL` and `NEXT_PUBLIC_API_URL` are set to `http://localhost:8080/api/v1`.
2. **Web Admin (`:3002`):**
   - Requires implementing `/login` (Blocker C1) and changing `limit=150` -> `limit=100` on Restaurants/Menu pages (Blocker C3) before live Admin UI demo.
   - Ensure an `admin` role test account exists in local `gastro_core_test`.
3. **Mobile (`:8081`):**
   - Always set `EXPO_PUBLIC_API_URL` in `.env` pointing to `:8080/api/v1` (never rely on `origin/main` `:3001` fallbacks).
   - Fix `authStore.ts:68` (`username` field on register) and `ai-planner.tsx:75` (`"HH:MM"` `start_time` + `end_time`) before live Mobile signup/planner demo.
4. **Backend Nginx Dynamic DNS:**
   - Merge M11.4 PR (`e3a1b12`, dynamic `resolver 127.0.0.11`) so rebuilding individual containers does not require restarting `nginx-gateway`.

---

## 7. Safe Shutdown & Demo Reset

```bash
cd /Users/thin/Developer/Gastrowise/KLTN-123-GastroWise-BE

# Safe shutdown — preserves mongo_test_data volume & seeded demo restaurants/dishes
docker compose --env-file .env.docker.local stop
# (NEVER run `docker compose down -v` during demo cycles!)
```

For targeted cleanup of ephemeral `e2e-m1012-*@local.gastrowise.test` accounts without deleting seeded restaurants or dishes, follow Section 11 of [M11.3-LOCAL-DEMO-RUNBOOK.md](./M11.3-LOCAL-DEMO-RUNBOOK.md).
