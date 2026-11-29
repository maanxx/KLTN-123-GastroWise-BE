# GastroWise — Local Demo Startup Guide

> **Cost & Data Safety:** Runs 100% locally (`$0/month`) using Docker Compose and isolated local MongoDB databases (`gastro_core_test`, `gastro_planning_test`). Never point `.env.docker.local` or any client `.env` at the legacy MongoDB Atlas database.

---

## 1. Prerequisites
- Docker Desktop with Docker Compose v2
- Node.js 20+ (Node 24 recommended for Backend) & npm
- All five repositories cloned side by side in the same parent folder:

```text
Gastrowise/
├── KLTN-123-GastroWise-BE/        # Nginx Gateway (:8080), Core, Planning, MongoDB
├── KLTN-123-GastroWise-AI/        # FastAPI AI Service (built by BE Docker Compose)
├── KLTN-123-GastroWise-FE/        # Next.js Web User (:3000)
├── KLTN-123-GastroWise-Admin-FE/  # Next.js Web Admin (:3002)
└── KLTN-123-GastroWise-Mobile/    # Expo Mobile App (Metro / Expo Go)
```

> **Branch Prerequisite:** All five repositories (`BE`, `AI`, `FE`, `Admin-FE`, `Mobile`) have completed their M12 integration merges onto **`main`**. Clone or pull the latest **`main`** branch in every repository before starting.

---

## 2. Port Map

| Service | Host Port | Container / Internal Port | Exposure |
|---|---|---|---|
| Nginx API Gateway | `8080` | `8080` | Host-accessible (`http://localhost:8080/api/v1`) |
| Web User (Next.js) | `3000` | — | Local browser (`http://localhost:3000`) |
| Web Admin (Next.js) | `3002` | — | Local browser (`http://localhost:3002`) |
| Core Service (NestJS) | *None* | `3001` | Private `gastrowise_network` only |
| Planning Service (NestJS) | *None* | `3003` | Private `gastrowise_network` only |
| AI Service (FastAPI) | *None* | `5000` | Private `gastrowise_network` only |
| MongoDB 7.0 (`mongo-test`) | *None* | `27017` | Private `gastrowise_network` only |

---

## 3. Environment Setup (Placeholders Only — Never Commit `.env*`)

1. **Backend & AI (`KLTN-123-GastroWise-BE/.env.docker.local`):**
   ```bash
   cd KLTN-123-GastroWise-BE
   cp .env.example .env.docker.local
   ```
   Set strong local-only values for:
   `MONGODB_ROOT_USERNAME`, `MONGODB_ROOT_PASSWORD`, `CORE_DB_USER`, `CORE_DB_PASSWORD`, `PLANNING_DB_USER`, `PLANNING_DB_PASSWORD`, `AI_DB_USER`, `AI_DB_PASSWORD`, `JWT_SECRET`, `INTERNAL_SERVICE_KEY`, `INTERNAL_AI_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, verify `CORE_DB_NAME_STAGING=gastro_core_test`, `PLANNING_DB_NAME_STAGING=gastro_planning_test`, `AI_MONGODB_DB_NAME=gastro_core_test`, and keep `ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3002,http://localhost:8080,http://localhost:8081,http://localhost:19006` (required because Nginx Gateway fails closed on CORS when unset).

2. **Web User (`KLTN-123-GastroWise-FE/.env.local`):**
   ```env
   NEXT_PUBLIC_API_GATEWAY_URL=http://localhost:8080/api/v1
   API_GATEWAY_INTERNAL_URL=http://127.0.0.1:8080/api/v1
   ```

3. **Web Admin (`KLTN-123-GastroWise-Admin-FE/.env.local`):**
   ```env
   NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1
   ```

4. **Mobile (`KLTN-123-GastroWise-Mobile/.env`):**
   - iOS Simulator: `EXPO_PUBLIC_API_URL=http://127.0.0.1:8080/api/v1`
   - Android Emulator: `EXPO_PUBLIC_API_URL=http://10.0.2.2:8080/api/v1`
   - Physical Device (same Wi-Fi): `EXPO_PUBLIC_API_URL=http://<YOUR_LAN_IP>:8080/api/v1`

---

## 4. Exact Startup Commands

### Step 1 — Start Backend, AI & Isolated MongoDB
```bash
cd KLTN-123-GastroWise-BE
docker compose --env-file .env.docker.local up -d --build
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
```

### Step 2 — Run Health Checks
```bash
# Public Gateway health
curl -sf http://localhost:8080/health && echo ""

# Internal Core & Planning DB readiness
docker exec gastrowise-core-service wget -qO- http://127.0.0.1:3001/health/ready && echo ""
docker exec gastrowise-planning-service wget -qO- http://127.0.0.1:3003/health/ready && echo ""

# Internal AI dataset readiness (expects data_status: DATA_READY)
docker exec gastrowise-ai-service curl -sf http://127.0.0.1:5000/ && echo ""

# Public discovery sanity check
curl -sf "http://localhost:8080/api/v1/restaurants?page=1&limit=3"
```

### Step 3 — Start Web User (`:3000`) & Web Admin (`:3002`)
```bash
# Terminal 1 — Web User
cd KLTN-123-GastroWise-FE
npm ci && npm run build && npm run start

# Terminal 2 — Web Admin
cd KLTN-123-GastroWise-Admin-FE
npm ci && npm run build && npm run start
```

### Step 4 — Start Mobile (Expo)
```bash
cd KLTN-123-GastroWise-Mobile
npm ci && npx expo start
```

> For interactive Simulator / Emulator / Physical Device smoke walkthrough steps (login/logout, discovery, restaurant details, AI chat, itinerary generation, and route display), follow `KLTN-123-GastroWise-Mobile/docs/MOBILE_MANUAL_SMOKE_CHECKLIST.md`.

---

## 5. Safe Demo Account Creation (Isolated Local DB Only)

Do not store hardcoded demo passwords in committed files. Create local accounts at demo time via Gateway:

```bash
# 1. Register local demo accounts via Gateway (choose your own local demo password)
curl -sf -X POST http://localhost:8080/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"demo_admin","email":"demo-admin@local.gastrowise.test","password":"<LOCAL_DEMO_PASSWORD>"}'

curl -sf -X POST http://localhost:8080/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"demo_owner","email":"demo-owner@local.gastrowise.test","password":"<LOCAL_DEMO_PASSWORD>"}'

# 2. Elevate local roles inside isolated gastro_core_test
set -a && source KLTN-123-GastroWise-BE/.env.docker.local && set +a
docker exec gastrowise-mongo-test mongosh "mongodb://${MONGODB_ROOT_USERNAME}:${MONGODB_ROOT_PASSWORD}@127.0.0.1:27017/admin" --quiet --eval '
  db.getSiblingDB("gastro_core_test").users.updateOne({ email: "demo-admin@local.gastrowise.test" }, { $set: { role: "admin" } });
  db.getSiblingDB("gastro_core_test").users.updateOne({ email: "demo-owner@local.gastrowise.test" }, { $set: { role: "owner" } });
'
```

Customer accounts can register directly at `http://localhost:3000/register` or in Mobile.

---

## 6. Safe Shutdown (Preserves Local Demo Data)
Stop Next.js and Expo with `Ctrl+C`, then stop Docker without deleting volumes:
```bash
cd KLTN-123-GastroWise-BE
docker compose --env-file .env.docker.local down
```
> Never run `docker compose down -v` during normal shutdown; that deletes `mongo_test_data`.

---

## 7. Troubleshooting
- **Gateway returns `502 Bad Gateway`:** Wait 10–15 seconds for `core-service` and `planning-service` health checks (`docker ps`), then re-run `curl http://localhost:8080/health`.
- **AI returns `503 DATABASE_UNAVAILABLE` or `EMPTY_DATASET`:** Confirm `gastro_core_test.restaurants` has seeded records and restart AI: `docker compose --env-file .env.docker.local restart ai-service`.
- **`401 Unauthorized` on protected pages:** Clear browser `localStorage` and re-login; confirm `JWT_SECRET` in `.env.docker.local` did not change between container restarts.
- **Owner sees `403 Forbidden` on restaurant edit:** Expected RBAC behavior for restaurants whose `ownerId` does not match the logged-in owner; create a restaurant while logged in as `owner` to demo permitted owner updates.
- **Physical Mobile device cannot reach `localhost`:** Replace `127.0.0.1` in `KLTN-123-GastroWise-Mobile/.env` with your host LAN IP (`http://<LAN_IP>:8080/api/v1`) or a free temporary HTTPS tunnel, then restart Expo with `npx expo start -c`.
