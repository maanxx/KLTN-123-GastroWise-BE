# GASTROWISE — MOBILE ↔ BACKEND CONNECTIVITY AUDIT & DIAGNOSTIC REPORT

- **Date:** 2026-12-01
- **Environment:** macOS Localhost + Physical iPhone (Expo Go SDK 58)
- **Repositories Audited:**
  - Backend: `maanxx/KLTN-123-GastroWise-BE` (`main`)
  - Mobile: `maanxx/KLTN-123-GastroWise-Mobile` (`fix/mobile-expo-sdk-58`)

---

## 1. Executive Summary

A full end-to-end connectivity audit was conducted between the GastroWise Mobile application (Expo React Native) and the GastroWise Backend stack (Nginx API Gateway + NestJS Core Service + NestJS Planning Service + FastAPI AI Service + isolated Docker MongoDB 7.0).

**Key Conclusions:**
- **Backend & Gateway are healthy and reachable** on both `http://localhost:8080` and `http://<MAC_LAN_IP>:8080`.
- The observed `301 Moved Permanently` on `/api/v1` and `404 Cannot GET /api/v1/` on `/api/v1/` are **normal, expected Nginx/NestJS behaviors** because NestJS has no root `@Get()` handler at `/api/v1/`. Actual Mobile endpoints (`/api/v1/restaurants`, `/api/v1/restaurants/weather-recommend`, `/api/v1/restaurants/recommended`, `/api/v1/auth/*`, `/api/v1/itineraries/*`) return `200`/`400`/`401` promptly.
- **Likely Root Causes / Hypotheses for `timeout of 15000ms exceeded`:**
  1. **Stale Metro Bundle Cache (Likely Root Cause):** Process start timestamps showed the running Metro Bundler started before the local Mobile `.env` file was updated to `<MAC_LAN_IP>`. Because `babel-preset-expo` inlines `EXPO_PUBLIC_*` variables at bundle transform time and caches them in Metro, Metro may have served a cached bundle pointing to a previous/unreachable LAN IP (causing TCP SYNs to time out at Axios's `15000ms` limit). While timestamps and the absence of Expo Go traffic in Nginx logs support this hypothesis, they do not independently prove the exact IP embedded in the active runtime bundle without re-testing after a clean `--clear` restart.
  2. **iOS / Wi-Fi Network Restrictions (Environmental Hypothesis):** iOS Local Network Privacy permission (`Settings → Privacy & Security → Local Network → Expo Go`) or Wi-Fi Client/AP Isolation on `/22` subnets can also silently drop LAN TCP traffic to port `8080`.

**Verdict:** **PASS WITH CONDITIONS** (Backend, Gateway, DB, and Mobile API paths are verified healthy; physical iPhone end-to-end verification remains pending until Metro is restarted with `--clear` and iOS Local Network / Wi-Fi reachability is confirmed on the physical device).

---

## 2. Current Architecture and Actual Request Flow

```text
Physical iPhone (Expo Go SDK 58)
  │  EXPO_PUBLIC_API_URL=http://<MAC_LAN_IP>:8080/api/v1
  │  Axios apiClient (baseURL = API_BASE_URL, timeout = 15000ms)
  ▼
MacBook Host (:8080) ──► Docker port binding 0.0.0.0:8080->8080/tcp
  │
  ▼
gastrowise-nginx-gateway (nginx:1.27-alpine, gastrowise_network)
  ├── GET  /health                   ──► static 200 JSON
  ├── ALL  /api/v1/itineraries*      ──► http://planning-service:3003 (read timeout 30s)
  ├── ALL  /api/v1/auth*             ──► http://core-service:3001 (read timeout 15s)
  └── ALL  /api/v1/*                 ──► http://core-service:3001 (read timeout 30s)
                                            │
                                            ├──► gastrowise-ai-service:5000 (internal)
                                            └──► gastrowise-mongo-test:27017 (internal)
```

---

## 3. Backend Gateway Diagnostics

Inspected `KLTN-123-GastroWise-BE/nginx/nginx.conf`:
- **Listening port:** `listen 8080;` mapped in `docker-compose.yml` as `"8080:8080"` (`0.0.0.0:8080->8080/tcp`, `[::]:8080->8080/tcp`).
- **Upstreams:**
  - `$core_upstream = http://core-service:3001`
  - `$planning_upstream = http://planning-service:3003`
  - Dynamic Docker DNS `resolver 127.0.0.11 valid=10s ipv6=off;`
- **Trailing slash behavior explained:**
  - `location /api/v1/` has a trailing slash, so requesting `/api/v1` triggers Nginx's standard `301 Moved Permanently` to `/api/v1/`.
  - Proxying `/api/v1/` to `core-service:3001` hits NestJS/Express (`X-Powered-By: Express`), which has no root controller at `/api/v1/` and returns `404 Cannot GET /api/v1/`.
- **CORS behavior for Mobile:**
  - Nginx uses `map $http_origin $cors_allowed_origin`. Native React Native requests from Expo Go do not send a browser `Origin` header (`$http_origin = ""`), so they bypass browser CORS restrictions cleanly and are never blocked by `cors_preflight_action`.
- **Nginx Access Logs:**
  - Confirmed requests from Web User (`:3000`), Web Admin (`:3002`), and `curl` all succeed with `200 OK` / `304`.
  - **Zero** requests from Expo Go / iOS (`CFNetwork` / `Expo`) appeared in `docker logs gastrowise-nginx-gateway`, indicating Mobile requests did not reach Nginx on port `8080`.

---

## 4. Microservices Diagnostics

All 5 Docker containers in `KLTN-123-GastroWise-BE/docker-compose.yml` are running and healthy:

| Container | Internal Port | Host Port | Health Status |
|---|---|---|---|
| `gastrowise-nginx-gateway` | `8080` | `8080` | `healthy` |
| `gastrowise-core-service` | `3001` | *None* (internal) | `READY` (`dbPingOk: true`, `latencyMs: 1`) |
| `gastrowise-planning-service` | `3003` | *None* (internal) | `READY` (`dbPingOk: true`, `latencyMs: 0`) |
| `gastrowise-ai-service` | `5000` | *None* (internal) | `DATA_READY` (`restaurants_loaded: 3`) |
| `gastrowise-mongo-test` | `27017` | *None* (internal) | `healthy` |

- **Global Prefix Check:**
  - `apps/core-service/src/main.ts:24`: `app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });`
  - `apps/planning-service/src/main.ts:33`: `app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });`
  - Both listen on `0.0.0.0`.
- **Host Firewall Check:**
  - `/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate` → `Firewall is disabled. (State = 0)`.

---

## 5. Mobile API Configuration Diagnostics

Inspected `KLTN-123-GastroWise-Mobile`:
- **Environment Configuration:** Configured for physical-device Gateway access via `http://<MAC_LAN_IP>:8080/api/v1` (no trailing slash).
  - *Note:* `.env.example` correctly documents port `8080` for Android Emulator (`http://10.0.2.2:8080/api/v1`), iOS Simulator (`http://127.0.0.1:8080/api/v1`), and Physical Device (`http://<HOST_LAN_IP>:8080/api/v1`).
- **Base URL Construction (`src/constants/index.ts`):**
  - `resolveGatewayBaseUrl()` trims whitespace, strips trailing slashes, and appends `/api/v1` only if missing.
  - Result with configured Gateway URL: `http://<MAC_LAN_IP>:8080/api/v1`.
- **Axios Client (`src/lib/api/client.ts`):**
  - `baseURL: API_BASE_URL`, `timeout: 15000`.
  - Attaches `Authorization: Bearer <token>` from `authStorage` (`SecureStore` on iOS/Android).
- **Endpoint Paths Audit:**
  - Inspected all `apiClient.*` calls across `src/app/` and `src/store/authStore.ts`.
  - Paths such as `/restaurants`, `/restaurants/weather-recommend`, `/restaurants/recommended`, `/restaurants/:id`, `/restaurants/:id/dishes`, `/restaurants/nearby`, `/restaurants/chat`, `/reviews/restaurant/:id`, `/auth/login`, `/auth/register`, `/auth/profile`, `/itineraries`, `/itineraries/generate`, `/favorites`, `/taste-dna/me` **all start with `/` and do NOT duplicate `/api/v1`**.

---

## 6. Database Connection Diagnostics

Verified via `docker-compose.yml` and container `/health/ready` probes (read-only, no secrets printed):
- **Database Engine:** Isolated local Docker `mongo:7.0` container (`gastrowise-mongo-test`) with SCRAM authentication on private bridge network `gastrowise_network`.
- **Core Service Database:** `gastro_core_test` (`CORE_MONGODB_URI=` explicitly cleared in compose so host Atlas URIs are never inherited).
- **Planning Service Database:** `gastro_planning_test` (`PLANNING_MONGODB_URI=` explicitly cleared in compose).
- **AI Service Database:** `gastro_core_test` (`restaurants` collection, 3 records loaded, 0 rejected).
- **Atlas Safety:** **Zero** connections to MongoDB Atlas (`mongodb+srv://`).

---

## 7. Root Cause Analysis

Possible causes of `timeout of 15000ms exceeded` on physical iOS:
1. **Stale Metro Bundle Environment Cache (Likely Root Cause):**
   - Inspection of the active Metro process start time and the local Mobile environment file modification time indicated that Metro started roughly 20 minutes before the environment file was updated to `<MAC_LAN_IP>`.
   - Expo inlines `EXPO_PUBLIC_API_URL` at transform time; if Metro is not restarted with `npx expo start --clear`, Expo Go can continue requesting a previous unreachable IP until Axios hits `timeout: 15000`.
   - *Caveat:* Process and file timestamps support this as a likely root cause, but do not independently prove the exact URL compiled inside the running JS bundle without re-testing after a clean `--clear` restart.
2. **Environmental / Network Blockers on iOS:**
   - If **Local Network** permission is denied for Expo Go on iOS, TCP connections to `<MAC_LAN_IP>:8080` time out silently.
   - On `/22` Wi-Fi subnets, some routers/APs enforce Client Isolation (blocking device-to-device traffic on port `8080`).

---

## 8. Verification Evidence

### Gateway & LAN IP API Verification
```text
$ curl -i -sS "http://<MAC_LAN_IP>:8080/health"
HTTP/1.1 200 OK
Server: nginx/1.27.5
X-Correlation-Id: 0ed20cb08c852d3254961b1be51c773c
{"status":"UP","gateway":"nginx-api-gateway","timestamp":"2026-11-30T17:08:21+00:00"}
(time=0.0029s)

$ curl -i -sS "http://<MAC_LAN_IP>:8080/api/v1/restaurants?page=1&limit=1"
HTTP/1.1 200 OK
Server: nginx/1.27.5
X-Powered-By: Express
X-Correlation-Id: 6dc5aec0d561409559da07abf421bb3d
{"data":[{"id":"6b0a8f389e583fdd0ef73e27","name":"Phở Hòa Pasteur","rating":4.5,...}],"meta":{"page":1,"limit":1,"total":3,"totalPages":3}}
(time=0.003s)

$ curl -sS -w "\nHTTP %{http_code} | time=%{time_total}s\n" "http://<MAC_LAN_IP>:8080/api/v1/restaurants/weather-recommend"
HTTP 200 | time=0.876s

$ curl -sS -w "\nHTTP %{http_code} | time=%{time_total}s\n" "http://<MAC_LAN_IP>:8080/api/v1/restaurants/recommended?lat=10.7769&lon=106.7009"
HTTP 200 | time=1.078s

$ curl -sS -w "\nHTTP %{http_code} | time=%{time_total}s\n" -X POST http://<MAC_LAN_IP>:8080/api/v1/auth/login -H "Content-Type: application/json" -d '{}'
{"message":["email should not be empty",...],"error":"Bad Request","statusCode":400}
HTTP 400 | time=0.006564s

$ curl -sS -w "\nHTTP %{http_code} | time=%{time_total}s\n" http://<MAC_LAN_IP>:8080/api/v1/itineraries
{"message":"Unauthorized","statusCode":401}
HTTP 401 | time=0.004697s
```

---

## 9. Issues Classified by Severity

| Severity | Finding | Impact |
|---|---|---|
| **HIGH** | Metro Bundler likely served a stale environment cache after `.env` IP update | Mobile requests hang targeting an old/unreachable IP until hitting `timeout of 15000ms exceeded`. |
| **MEDIUM** | `apiClient` global Axios timeout is `15000ms`, while Nginx `proxy_read_timeout` for `/api/v1/` and `/api/v1/itineraries` is `30s` | Heavy AI chat (`/restaurants/chat`) or itinerary generation (`/itineraries/generate`) requests taking 16–25s could time out client-side prematurely. |
| **LOW** | Local non-committed `.env` comments should match `.env.example` port `8080` | Prevents accidental use of internal port `:3001` during local Android testing (`core-service:3001` is not exposed to host). |
| **INFO** | `/api/v1` returns `301` and `/api/v1/` returns `404` | Normal NestJS behavior (no root handler); does not affect Mobile endpoints. |

---

## 10. Recommended Fixes

1. **Immediate Operational Steps:**
   - Stop any stale Metro process and restart Metro with cache cleared (`npx expo start --clear`) so `EXPO_PUBLIC_API_URL=http://<MAC_LAN_IP>:8080/api/v1` is freshly bundled.
   - Verify on the iPhone itself (in Safari) that `http://<MAC_LAN_IP>:8080/health` returns JSON `{"status":"UP",...}` to rule out Wi-Fi Client Isolation.
   - Confirm **iOS Settings → Privacy & Security → Local Network → Expo Go** is **ON**.
2. **Mobile Client Hardening (Follow-up):**
   - Harden `resolveGatewayBaseUrl()` validation, align client timeouts per endpoint class (`15s` ordinary / `20s` recommendations / `30s` AI & itinerary operations), and add dev-only Gateway diagnostics.

---

## 11. Step-by-Step Manual Testing Instructions (Physical iPhone)

1. **Verify Wi-Fi Reachability from iPhone Safari:**
   Open Safari on your iPhone and visit:
   `http://<MAC_LAN_IP>:8080/health`
   - Expected: `{"status":"UP","gateway":"nginx-api-gateway",...}`
   - If Safari times out, the current Wi-Fi network likely has **Client Isolation** enabled — switch both MacBook and iPhone to a personal hotspot or home router.
2. **Restart Metro with Cache Clear:**
   ```bash
   # Stop existing Metro process first (Ctrl+C in its terminal)
   cd KLTN-123-GastroWise-Mobile
   npx expo start --clear
   ```
3. **Open in Expo Go (SDK 58):**
   Scan the QR code on iPhone and check:
   - Home screen loads restaurant data and weather recommendations without timeout.
   - Nginx logs (`docker logs -f gastrowise-nginx-gateway`) show incoming requests from the iPhone.

---

## 12. Final Integration Readiness Verdict

**Verdict: PASS WITH CONDITIONS**

- **PASS:** Backend Gateway (`:8080`), Core Service, Planning Service, AI Service, isolated MongoDB (`gastro_core_test`, `gastro_planning_test`), and all Mobile API path contracts are verified working end-to-end in `<1.1s` (discovery in `<15ms`) on `<MAC_LAN_IP>:8080`.
- **CONDITION:** Physical iPhone end-to-end verification in Expo Go remains **pending** until executed after a clean Metro restart (`npx expo start --clear`) and confirmation that the Wi-Fi network permits device-to-device traffic on port `8080`.
