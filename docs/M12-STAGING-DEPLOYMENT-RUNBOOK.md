# GastroWise — M12.1 Free-Tier Staging Deployment & Rollback Runbook

> **Scope:** Free-tier staging deployment safety, port isolation, environment variable inventory, and rollback procedures across all GastroWise repositories (`BE`, `FE`, `Admin-FE`, `Mobile`, `AI`).

---

## 1. Free-Tier Staging Architecture & Hard Safety Boundaries

- **Single Public Ingress:** Only **Nginx API Gateway (`:8080`)** (fronted by HTTPS reverse proxy / free-tier tunnel such as Cloudflare Quick Tunnel / Render Web Service) is exposed to external clients.
- **Internal Ports Remain Unexposed:** `core-service` (`:3001`), `planning-service` (`:3003`), `ai-service` (`:5000`), and MongoDB (`:27017`) bind strictly to the internal container network via Docker `expose:` (never host `ports:`).
- **Database Isolation:**
  - **Local Docker Demo:** Uses isolated `gastro_core_test` and `gastro_planning_test` inside `gastrowise-mongo-test` with SCRAM authentication.
  - **Free-Tier Staging:** Must provision a **brand-new isolated MongoDB database/cluster** (e.g., fresh MongoDB Atlas M0 free-tier cluster or self-hosted container) with distinct `CORE_DB_NAME_STAGING` / `PLANNING_DB_NAME_STAGING`. **NEVER connect to the legacy shared Atlas cluster or run production migrations against staging.**
- **Free-Tier Hosting Map ($0/month):**
  - **Web User (`KLTN-123-GastroWise-FE`):** Vercel Hobby (`https://kltn-123-gastrowise-fe*.vercel.app`)
  - **Web Admin (`KLTN-123-GastroWise-Admin-FE`):** Vercel Hobby (`https://kltn-123-gastrowise-admin-fe*.vercel.app`)
  - **Mobile (`KLTN-123-GastroWise-Mobile`):** Expo Go / EAS Update Preview / Expo Export
  - **Backend + AI (`BE` + `AI`):** Local Docker Compose + HTTPS tunnel or single free-tier container host exposing Gateway `:8080` only

---

## 2. Repository Environment Variable Inventory

### A. Backend (`KLTN-123-GastroWise-BE`)
Copy `.env.example` to `.env.docker.local` (or host secret store; **never commit**):
- **Database (Isolated Staging/Local ONLY):** `MONGODB_ROOT_USERNAME`, `MONGODB_ROOT_PASSWORD`, `CORE_DB_NAME_STAGING=gastro_core_test`, `PLANNING_DB_NAME_STAGING=gastro_planning_test`, `CORE_DB_USER`, `CORE_DB_PASSWORD`, `PLANNING_DB_USER`, `PLANNING_DB_PASSWORD`, `AI_DB_USER`, `AI_DB_PASSWORD`, `MONGO_HOST=mongo-test`, `MONGO_PORT=27017`
- **Auth & Internal Mesh:** `JWT_SECRET` (32+ chars), `JWT_EXPIRES_IN=1d`, `INTERNAL_SERVICE_KEY` (32+ chars), `INTERNAL_AI_KEY` (32+ chars)
- **Internal Routing (Docker DNS):** `CORE_SERVICE_URL=http://core-service:3001`, `PLANNING_SERVICE_URL=http://planning-service:3003`, `AI_SERVICE_URL=http://ai-service:5000`
- **Gateway & CORS:** `PUBLIC_GATEWAY_URL`, `FRONTEND_URL`, `ALLOWED_ORIGINS` (comma-separated Web/Admin staging & localhost origins)
- **Optional OAuth / AI / Mail:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`

### B. Web User (`KLTN-123-GastroWise-FE`)
- `NEXT_PUBLIC_API_GATEWAY_URL`: `http://localhost:8080/api/v1` (local) or `https://<STAGING_GATEWAY_HOST>/api/v1` (staging)
- `API_GATEWAY_INTERNAL_URL` *(optional)*: SSR override (defaults to `NEXT_PUBLIC_API_GATEWAY_URL`, then `http://127.0.0.1:8080/api/v1`)
- `NEXT_PUBLIC_APP_NAME`: `GastroWise`

### C. Web Admin (`KLTN-123-GastroWise-Admin-FE`)
- `NEXT_PUBLIC_API_URL`: `http://localhost:8080/api/v1` (local) or `https://<STAGING_GATEWAY_HOST>/api/v1` (staging)
- `NEXT_PUBLIC_APP_NAME`: `GastroWise Admin`

### D. Mobile (`KLTN-123-GastroWise-Mobile`)
- `EXPO_PUBLIC_API_URL`:
  - iOS Simulator / Web fallback: `http://127.0.0.1:8080/api/v1`
  - Android Emulator fallback: `http://10.0.2.2:8080/api/v1`
  - Physical device (LAN): `http://<HOST_LAN_IP>:8080/api/v1`
  - Staging: `https://<STAGING_GATEWAY_HOST>/api/v1`

### E. AI Service (`KLTN-123-GastroWise-AI`)
- `INTERNAL_AI_KEY`: Must match Backend `INTERNAL_AI_KEY` (`X-Internal-AI-Key`)
- `MONGODB_URI` / `MONGODB_DB_NAME`: Isolated `gastro_core_test` (read-only `AI_DB_USER` inside Docker)

---

## 3. Verification Commands (Non-Destructive)

```bash
# Gateway health
curl -sS -i http://127.0.0.1:8080/health

# CORS check for Web User (:3000), Web Admin (:3002), and scoped Vercel staging
curl -sS -D - -o /dev/null -H "Origin: https://kltn-123-gastrowise-fe.vercel.app" "http://127.0.0.1:8080/api/v1/restaurants?page=1&limit=1"

# Automated Backend & Cross-Service Gateway E2E
E2E_CHECK_DOCKER=true npm run test:e2e:frontend
SMOKE_CHECK_DOCKER=true npm run test:e2e:smoke
E2E_CHECK_DOCKER=true npm run test:e2e:itinerary
```

---

## 4. Rollback Instructions

### Backend & Nginx Gateway (`BE` / `AI`)
1. Preserve the database volume (`mongo_test_data`); never run `docker compose down -v` during rollback.
2. Check out the previous known-good tag/commit:
   ```bash
   git checkout <PREVIOUS_GOOD_SHA>
   docker compose --env-file .env.docker.local up -d --build nginx-gateway core-service planning-service ai-service
   curl -sS http://127.0.0.1:8080/health
   ```

### Web User (`FE`) & Web Admin (`Admin-FE`)
1. **Vercel Instant Rollback:** Open Vercel Project -> **Deployments** -> select last healthy deployment -> **Promote / Instant Rollback** (restores edge build & previous `NEXT_PUBLIC_*` env bundle immediately).
2. **Git rollback:** `git revert <COMMIT_SHA>` and push to redeploy.

### Mobile (`Mobile`)
1. **EAS Update / Export rollback:** Publish/promote the previous healthy commit SHA (`git checkout <PREVIOUS_GOOD_SHA>`) or previous EAS Update channel group.
2. **Client config rollback:** Restore `.env` / EAS secret `EXPO_PUBLIC_API_URL` to last healthy Gateway URL and re-export bundle.
