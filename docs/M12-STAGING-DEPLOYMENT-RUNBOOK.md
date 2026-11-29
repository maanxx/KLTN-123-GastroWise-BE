# GastroWise — M12.1 Staging Deployment & Rollback Runbook

> **Scope:** Staging deployment safety, port isolation, explicit CORS configuration, environment variable inventory, and rollback procedures across all GastroWise repositories (`BE`, `FE`, `Admin-FE`, `Mobile`, `AI`).
>
> **Important Notice on Free-Tier Hosting:** Any third-party free-tier services mentioned in this runbook (e.g., Vercel Hobby, MongoDB Atlas M0, Expo/EAS Free, Render Free, Cloudflare Quick Tunnels) are **not guaranteed to remain available, unchanged, or free**. Pricing, bandwidth/compute quotas, idle spin-down policies, and terms of service are controlled by external providers and may change without notice. Use free-tier infrastructure strictly for temporary staging or academic demonstrations—never as a guaranteed production SLA.

---

## 1. Staging Architecture & Hard Safety Boundaries

- **Single Public Ingress:** Only **Nginx API Gateway (`:8080`)** (fronted by an HTTPS reverse proxy or temporary HTTPS tunnel) is exposed to external clients.
- **Internal Ports Remain Unexposed:** `core-service` (`:3001`), `planning-service` (`:3003`), `ai-service` (`:5000`), and MongoDB (`:27017`) bind strictly to the internal container network via Docker `expose:` (never host `ports:`).
- **Explicit, Fail-Closed CORS Boundary:**
  - `nginx/nginx.conf` fails closed by default (`default ""`) and loads exact literal origins generated at container startup by `nginx/15-generate-cors-map.sh` from `ALLOWED_ORIGINS` / `CORS_ALLOWED_ORIGINS` / `FRONTEND_URL`.
  - Wildcard `*` and broad hosting regex patterns are **never** permitted with `Access-Control-Allow-Credentials: true`.
  - Disallowed `Origin` `OPTIONS` preflight requests receive `403 Forbidden` with zero `Access-Control-*` headers.
  - Local/demo `localhost` origins are **never** hardcoded into `nginx/nginx.conf`, `docker-compose.yml`, or NestJS `NODE_ENV=production` runtimes; every staging/production deployment must explicitly specify its exact `https://` frontend origins.
- **Database Isolation:**
  - **Local Docker Demo:** Uses isolated `gastro_core_test` and `gastro_planning_test` inside `gastrowise-mongo-test` with SCRAM authentication (`--auth`).
  - **Staging:** Must provision a **brand-new isolated MongoDB database/cluster** (e.g., separate self-hosted container or isolated staging cluster) with distinct `CORE_DB_NAME_STAGING` / `PLANNING_DB_NAME_STAGING` and dedicated least-privilege credentials. **NEVER connect staging to the legacy shared Atlas cluster or run production migrations against staging.**
- **Illustrative Low-Cost / Free-Tier Staging Topology (Subject to Third-Party Availability & Quotas):**
  - **Web User (`KLTN-123-GastroWise-FE`):** Static/SSR host (e.g., Vercel Hobby) with its exact origin added to Backend `ALLOWED_ORIGINS`
  - **Web Admin (`KLTN-123-GastroWise-Admin-FE`):** Static/SSR host (e.g., Vercel Hobby) with its exact origin added to Backend `ALLOWED_ORIGINS`
  - **Mobile (`KLTN-123-GastroWise-Mobile`):** Expo Go / EAS Update Preview / Expo Export
  - **Backend + AI (`BE` + `AI`):** Local Docker Compose + HTTPS reverse proxy/tunnel or single container host exposing Gateway `:8080` only

---

## 2. Repository Environment Variable Inventory

### A. Backend (`KLTN-123-GastroWise-BE`)
Copy `.env.example` to `.env.docker.local` (or host secret store; **never commit**):
- **Database (Isolated Staging/Local ONLY):** `MONGODB_ROOT_USERNAME`, `MONGODB_ROOT_PASSWORD`, `CORE_DB_NAME_STAGING=gastro_core_test`, `PLANNING_DB_NAME_STAGING=gastro_planning_test`, `CORE_DB_USER`, `CORE_DB_PASSWORD`, `PLANNING_DB_USER`, `PLANNING_DB_PASSWORD`, `AI_DB_USER`, `AI_DB_PASSWORD`, `MONGO_HOST=mongo-test`, `MONGO_PORT=27017`
- **Auth & Internal Mesh:** `JWT_SECRET` (32+ chars), `JWT_EXPIRES_IN=1d`, `INTERNAL_SERVICE_KEY` (32+ chars), `INTERNAL_AI_KEY` (32+ chars)
- **Internal Routing (Docker DNS):** `CORE_SERVICE_URL=http://core-service:3001`, `PLANNING_SERVICE_URL=http://planning-service:3003`, `AI_SERVICE_URL=http://ai-service:5000`
- **Gateway & Explicit CORS (Required for browser clients):**
  - `PUBLIC_GATEWAY_URL`: `http://localhost:8080` (local) or `https://<STAGING_GATEWAY_HOST>` (staging)
  - `FRONTEND_URL`: Exact Web User origin (used for OAuth redirect and merged into CORS allowlist)
  - `ALLOWED_ORIGINS`: Comma-separated exact `scheme://host[:port]` origins shared by Nginx Gateway, Core Service, and Planning Service (e.g., `http://localhost:3000,http://localhost:3002` locally; **replace entirely** with exact `https://` Web User & Web Admin origins in staging/production—never include `localhost` or `*` in production)
  - `CORS_ALLOWED_ORIGINS` *(optional)*: Additional comma-separated exact origins merged with `ALLOWED_ORIGINS`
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
# 1. Nginx syntax validation inside container
docker exec gastrowise-nginx-gateway nginx -t

# 2. Gateway health
curl -sS -i http://127.0.0.1:8080/health

# 3. Allowed Origin GET & OPTIONS preflight (must match an explicit origin in ALLOWED_ORIGINS)
curl -sS -D - -o /dev/null -H "Origin: http://localhost:3000" "http://127.0.0.1:8080/api/v1/restaurants?page=1&limit=1"
curl -sS -D - -o /dev/null -X OPTIONS \
  -H "Origin: http://localhost:3000" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Authorization,Content-Type" \
  "http://127.0.0.1:8080/api/v1/auth/login"

# 4. Disallowed / lookalike Origin OPTIONS preflight (must return HTTP 403 with NO Access-Control-* headers)
curl -sS -D - -o /dev/null -X OPTIONS \
  -H "Origin: https://gastrowise-attacker.vercel.app" \
  -H "Access-Control-Request-Method: POST" \
  "http://127.0.0.1:8080/api/v1/auth/login"

# 5. Automated Backend & Cross-Service Gateway E2E
E2E_CHECK_DOCKER=true npm run test:e2e:frontend
SMOKE_CHECK_DOCKER=true npm run test:e2e:smoke
E2E_CHECK_DOCKER=true npm run test:e2e:itinerary
```

---

## 4. Safe Rollback Instructions

### Backend & Nginx Gateway (`BE` / `AI`)
1. **Preserve database state:** Never run `docker compose down -v`, drop collections, or run destructive database commands during rollback. Confirm the isolated volume exists before restarting:
   ```bash
   docker volume ls | grep mongo_test_data
   ```
2. **Never target MongoDB Atlas during staging/local rollback:** Confirm `.env.docker.local` has no Atlas URI overrides and `docker-compose.yml` pins `MONGO_HOST=mongo-test`.
3. **Revert application & Gateway containers to the previous known-good commit:**
   ```bash
   git checkout <PREVIOUS_GOOD_SHA>
   docker compose --env-file .env.docker.local up -d --build --no-deps nginx-gateway core-service planning-service ai-service
   docker exec gastrowise-nginx-gateway nginx -t
   curl -sS http://127.0.0.1:8080/health
   ```
4. If rolling back only CORS origins, update `ALLOWED_ORIGINS` in `.env.docker.local` (or host secret store) and recreate only `nginx-gateway`:
   ```bash
   docker compose --env-file .env.docker.local up -d --force-recreate --no-deps nginx-gateway
   docker exec gastrowise-nginx-gateway nginx -t
   ```

### Web User (`FE`) & Web Admin (`Admin-FE`)
1. **Hosting Instant Rollback:** In your frontend host (e.g., Vercel Project -> **Deployments**), select the last healthy deployment and trigger **Promote / Instant Rollback** to restore the previous build and `NEXT_PUBLIC_*` environment bundle immediately.
2. **Git rollback:** `git revert <COMMIT_SHA>` and push to redeploy cleanly without rewriting shared branch history.

### Mobile (`Mobile`)
1. **EAS Update / Export rollback:** Promote the previous healthy EAS Update channel group or rebuild from `<PREVIOUS_GOOD_SHA>`.
2. **Client config rollback:** Restore `.env` / EAS secret `EXPO_PUBLIC_API_URL` to the last healthy Gateway URL and re-export the bundle.
