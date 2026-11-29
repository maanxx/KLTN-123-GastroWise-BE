# GastroWise — M12.0 Full-Stack Integration Audit

> **Milestone:** M12.0 — Full-Stack Integration Audit & Demo Readiness
>
> **Scope:** Complete cross-repository audit of Backend (`BE`), Web User (`FE`), Web Admin (`Admin-FE`), and Mobile (`Mobile`) against the current microservices + Nginx API Gateway architecture.
>
> **Safety Note:** All live checks executed strictly against local Docker MongoDB (`gastro_core_test`, `gastro_planning_test`). Zero Atlas/production connections, zero secret values printed, zero modifications made to external frontend repositories.

---

## 1. Executive Summary & Ecosystem Baseline

The **GastroWise Backend** (NestJS Core Service `:3001`, NestJS Planning Service `:3003`, FastAPI AI Service `:5000`, MongoDB 7.0 SCRAM-isolated DBs, and Nginx API Gateway `:8080`) is **verified ready** for local demo and integration (`311/311` microservice unit/integration tests, `19/19` safety tests, `19/19` live Gateway frontend integration E2E checks passing).

However, auditing the **default branches (`origin/main`)** of all three client repositories revealed **Critical and High integration blockers** across **Web User**, **Web Admin**, and **Mobile** caused by architectural drift from the pre-microservices monolith (`:3001` / `:5000` direct calls, missing `/api/v1`, fragmented token storage, DTO mismatches, fail-open Admin auth guard, and fake-success error masking). These client-side blockers **MUST** be resolved in follow-up client PRs before conducting an unscripted full-stack graduation demo.

### Audited Repository Baseline (Default Branches)

| Repository | Default Branch | Audited Commit SHA | Framework & Dev Port | Local `node_modules` | Notes |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Backend (`KLTN-123-GastroWise-BE`)** | `origin/main` | `2f9a7a7` (M11.3 merged) | NestJS 11 + Nginx `:8080` | Present | M11.4 PR (`e3a1b12`, dynamic Nginx Docker DNS) pending merge to `main` |
| **Web User (`KLTN-123-GastroWise-FE`)** | `origin/main` | `252aafe` | Next.js `14.2.5`, React 18, `:3000` | Present | `npx tsc --noEmit` passed (`exit 0`) |
| **Web Admin (`KLTN-123-GastroWise-Admin-FE`)** | `origin/main` | `0f2c75e` | Next.js `15.0.0`, React 19 RC, `:3002` | Absent | `start` omits `-p 3002`; missing `.env.example`; ESLint 8/9 & `@types/react 18` drift |
| **Mobile (`KLTN-123-GastroWise-Mobile`)** | `origin/main` | `c766ca6` | Expo `~57.0`, RN `0.86.3`, Metro `:8081` | Absent | Unmerged branch `feature/m6-2-1-ci-integration-automation` (`0cf568f`) only updated `:3001->:8080` in constants & `scripts/e2e.sh`; zero screen/store DTO fixes |
| **AI Service (`KLTN-123-GastroWise-AI`)** | local sibling | Running in Docker | FastAPI + Python `3.12-slim`, internal `:5000` | Docker image | Built & healthy in Docker (`DATA_READY`, 3 restaurants loaded) |

---

## 2. Prioritized Integration Blockers (Critical / High / Medium / Low)

### CRITICAL (P0 — Blocks Live Graduation Demo Immediately)

| ID | Repo | Exact Reference | Root Cause & Verified Evidence | Required Remediation |
| :--- | :--- | :--- | :--- | :--- |
| **C1** | **Web Admin** | `src/shared/components/layout/AdminLayout.tsx:43-79`, missing `/login` | **No login page & fail-open auth bypass.** Admin FE runs on `:3002` (cannot share `:3000` `localStorage`), has zero `POST /auth/login` flow, and `AdminLayout.tsx:74-79` sets `setIsAuthorized(true)` unconditionally when unauthenticated or when `GET /auth/profile` fails -> renders Admin shell to unauthenticated users, then all BE calls fail `401`. | Add dedicated `/login` page calling `POST /api/v1/auth/login`, fail-closed redirect to `/login` when unauthenticated or profile fails, and unify token storage key (`accessToken`). |
| **C2** | **Web Admin** | `src/shared/lib/axios.ts:5,14,19` | **Bypasses Nginx Gateway (`:8080`) & omits `/api/v1`.** Defaults to `http://localhost:3001` (404 on every route because NestJS sets `api/v1` global prefix; `/itineraries/*` lives on Planning `:3003`, not Core `:3001`; `:3001` is internal-only in Docker). | Set `NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1`, remove `:3001` fallback, add `.env.example`, and unify `apiClient`/`restaurantClient`/`authClient`. |
| **C3** | **Web Admin** | `src/app/restaurants/page.tsx:84`, `src/app/menu/page.tsx:91` | **HTTP `400 Bad Request` on Restaurants & Menu pages.** Both request `GET /restaurants?limit=150`, but BE `QueryRestaurantsDto` enforces `@Max(100)`. **Live probe verified:** `GET :8080/api/v1/restaurants?limit=150` -> `HTTP 400`. | Change `limit=150` to `limit=100` (or implement real server-side pagination). |
| **C4** | **Mobile** | `.env.example:3`, `src/constants/index.ts:9-13` | **Bypasses Nginx Gateway (`:8080`) & drops `/api/v1` on fallback.** On `origin/main`, `.env.example` hardcodes `http://192.168.1.15:3001/api/v1` and fallbacks return `http://10.0.2.2:3001` / `http://localhost:3001` (even unmerged `feature/m6-2-1-ci-integration-automation` still omits `/api/v1` in `src/constants/index.ts:10,13`!). All Planning `/itineraries/*` calls fail on `:3001`. | Update fallbacks to `http://10.0.2.2:8080/api/v1` (Android) and `http://127.0.0.1:8080/api/v1` (iOS/Web), and update `.env.example` to `http://<HOST_LAN_IP>:8080/api/v1`. |
| **C5** | **Mobile** | `src/store/authStore.ts:68`, `src/app/(auth)/register.tsx:41-46` | **Registration fails with HTTP `400`.** Sends `{ name, email, phone, password }` to `POST /auth/register`; BE `RegisterDto` requires `username` (and `ValidationPipe({ whitelist: true })` strips `name`/`phone`). | Send `{ username, email, password }` (mapping `name` or dedicated `username` input). |
| **C6** | **Mobile** | `src/app/ai-planner.tsx:75,88-97` | **Itinerary generation fails with HTTP `400` and fakes success.** Sends `start_time: 'Buổi Tối (18:00 - 21:30)'` instead of `"HH:MM"`, omits required `end_time`, and `catch` block displays a fake `"Thành Công! 🎉"` alert masking the failure. | Map UI time slot to canonical `start_time: "18:00"`, `end_time: "21:30"`, remove fake-success catch block, and surface real API error messages. |
| **C7** | **Web User** | `AllRestaurantsSSR.tsx:8`, `FeaturedRestaurantsSSR.tsx:6`, `PersonalizedRecommendationsSSR.tsx:6` | **Homepage & Explore SSR use wrong env var & obsolete `:3001`.** All 3 SSR components read `process.env.NEXT_PUBLIC_API_URL \|\| "http://localhost:3001"` (not in `.env.example` or `.env.local`!) instead of `NEXT_PUBLIC_API_GATEWAY_URL`, causing SSR homepage/explore fetches to fail in Docker (`:3001` closed on host) and render empty lists. | Read `process.env.NEXT_PUBLIC_API_GATEWAY_URL \|\| "http://127.0.0.1:8080/api/v1"` across all SSR components. |
| **C8** | **Web User** | `GastroBotWidget.tsx:53`, `ImageSearchModal.tsx:59` | **Browser calls internal AI container directly on `http://127.0.0.1:5000`.** Port `5000` is NOT published by Docker (and on macOS host `:5000` is Apple `AirTunes` returning `403`!). Both active global widgets always fail into mock fallbacks. | Route chat through Gateway `POST /api/v1/restaurants/chat` and image search through Gateway `POST /api/v1/restaurants/search-by-image`. |

### HIGH (P1 — Breaks Core User / Admin Workflows or Security Hygiene)

| ID | Repo | Exact Reference | Root Cause & Verified Evidence | Required Remediation |
| :--- | :--- | :--- | :--- | :--- |
| **H1** | **Web User** | `src/lib/api/axios.ts:16`, `axiosClient.ts:14`, `client.ts:25`, `profile/page.tsx:57-61` | **3 competing Axios clients & fragmented token keys.** `axios.ts` reads `localStorage['accessToken']` (never written -> `restaurant.api.ts` sends zero auth); `axiosClient.ts` reads `localStorage['token']` only (breaks `rememberMe=false` which writes `sessionStorage`); `profile/page.tsx` logout forgets `removeAuthToken()`. | Consolidate to one Axios client reading a single token helper (`localStorage`/`sessionStorage`), clear both tokens on logout, and call `POST /api/v1/auth/logout`. |
| **H2** | **Web User** | `src/app/(main)/restaurant/[id]/page.tsx:19,115` | **Review API called with slugged ID.** Passes raw `params.id` (e.g. `pho-hoa-<24hex>`) to `GET /reviews/restaurant/:id` and `POST /reviews` without stripping the slug prefix (unlike `restaurant.api.ts:43`), breaking reviews for slugged URLs. | Pass extracted 24-hex ObjectId (`cleanId`) to `getReviewsByRestaurant` and `ReviewModal`. |
| **H3** | **Web User** | `src/lib/api/itinerary.api.ts:3-11`, `ai-planner/page.tsx:47-58`, `OptionsStep.tsx:48-60` | **Itinerary DTO drift.** Sends ISO datetime strings for `start_time`/`end_time` instead of `"HH:MM"`, sends optional `prompt` (required by BE), omits `routing_mode`, and `OptionsStep` drops cuisine/dietary/people preferences. | Send canonical `GenerateItineraryDto`: required `prompt`, `"HH:MM"` `start_time`/`end_time`, non-zero top-level `lat`/`lng`, `budget`, `desired_stops`, `routing_mode`. |
| **H4** | **Web User** | `src/lib/api/restaurant.api.ts:50-61`, `src/types/api.ts` | **Recommendations & pagination mismatch.** `getRecommendations()` calls `GET /restaurants` instead of `GET /api/v1/recommendations/food`; `getRestaurantMenu()` calls deprecated `/restaurants/:id/menu`; `types/api.ts` expects `pageSize`/`sortOrder`/`pagination` instead of `limit`/`order`/`meta`. | Point recommendations to `GET /api/v1/recommendations/food` (`QueryFoodRecommendationsDto`), menu to `GET /api/v1/restaurants/:id/dishes`, and align response types with `{ data, meta }`. |
| **H5** | **Web User** | `src/lib/api/notification.api.ts:16,56`, `Navbar.tsx:34,44` | **Polls non-existent `/notifications` every 30s.** **Live probe verified:** `GET :8080/api/v1/notifications` -> `HTTP 404` (no `NotificationsModule` in BE). Error triggers 3 hardcoded fake notifications. | Disable/gate polling until a backend notifications module is implemented, or remove mock injection. |
| **H6** | **Web User** | `login/page.tsx:158,184`, `register/page.tsx:134,160` | **Broken Facebook OAuth & `:3001` OAuth fallback.** `/auth/facebook` does not exist (**Live probe verified:** `HTTP 404`); Google OAuth falls back to `http://localhost:3001/auth/google`. | Remove/hide Facebook OAuth button and fallback OAuth base URL to `http://localhost:8080/api/v1`. |
| **H7** | **Mobile** | `src/app/profile/two-factor.tsx:49`, `src/app/profile/edit.tsx:37` | **2FA enable & profile edit field mismatches.** `POST /auth/2fa/enable` sends `{ totpCode }` while BE `Enable2FADto` expects `{ code }` (`400`); `PATCH /auth/profile` sends `firstName` while Mobile `User` model displays `name`. | Send `{ code: totpCode }` to `/auth/2fa/enable`; align `User` profile display with `firstName`/`lastName`/`username`/`fullName`. |
| **H8** | **Mobile** | `src/lib/api/client.ts:37-44`, `src/store/authStore.ts:94-108` | **No session refresh, stale Zustand on 401, Web storage crash.** `401` interceptor clears `SecureStore` but leaves Zustand `useAuthStore` authenticated and never redirects to login; `checkAuth()` never validates token via `GET /auth/profile`; `SecureStore` fails on Expo Web (`npm run web`). | Reset `useAuthStore` + navigate to `/(auth)/login` on 401; validate token on startup via `GET /auth/profile` or implement `/auth/refresh`; add `Platform.OS === 'web'` storage fallback. |
| **H9** | **Web Admin** | `AdminLayout.tsx:24-32,51,65,85-89`, `users/page.tsx:16,161` | **RBAC & logout mismatch.** UI exposes Admin-only tabs (`/users`, `/itineraries`, `/contacts`) to `owner` and non-existent `merchant` roles -> triggers `403` from BE `@Roles('admin')`. Logout leaves `admin_token`/`accessToken` in storage and never calls `POST /auth/logout`. | Hide Admin-only routes from `owner`, remove `merchant` references, clear all token keys on logout, and call `POST /api/v1/auth/logout`. |
| **H10** | **Backend (FIXED in M12.0)** | `apps/core-service/src/users/users.service.ts:91-97`, `auth.controller.ts:142`, `main.ts:30-38` | **Admin user filter & avatar URL bugs in BE.** `UsersService.findAll` rewrote `role=owner` -> `'merchant'` and ignored `status=active\|banned`; `uploadAvatar` hardcoded `http://localhost:3001/uploads/...`; Core/Planning `defaultAllowedOrigins` omitted `http://localhost:3002`. | **FIXED & unit-tested in this M12.0 branch** (see Section 8). |

### MEDIUM (P2 — Partial Functionality, Stale Endpoints, or Misleading UX)

| ID | Repo | Exact Reference | Finding |
| :--- | :--- | :--- | :--- |
| **M1** | **Backend (Fixed in M11.4 PR)** | `nginx/nginx.conf` on `main` (`2f9a7a7`) | Static `upstream core_service` caches old container IP when containers are rebuilt/recreated without restarting `nginx-gateway`. Already resolved in M11.4 PR (`e3a1b12`, dynamic `resolver 127.0.0.11`) — merge M11.4 PR before demo. |
| **M2** | **Mobile** | `src/app/restaurant/[id].tsx:279`, `restaurant/review/[id].tsx` | Detail screen expects inline `restaurant.menu` (never calls `GET /api/v1/restaurants/:id/dishes`) and never fetches `GET /api/v1/reviews/restaurant/:id`. |
| **M3** | **Mobile** | `src/app/restaurant/booking/[id].tsx:52-69`, `favorites.tsx:96,176` | Calls unsupported `POST /reservations` (**Live probe verified:** `HTTP 404`) and fakes `"Đặt bàn thành công"` in `catch`; `favorites.tsx` fakes success on `PATCH /auth/profile` error and shows random `/restaurants` as saved favorites when empty/errored. |
| **M4** | **Web Admin** | `src/app/reviews/page.tsx:90,302`, `src/app/menu/page.tsx:90` | Review sentiment filter sends `POS/NEU/NEG`, missing `POSITIVE/NEUTRAL/NEGATIVE` in BE exact-match filter; `migrate-sentiment` risks 10s Axios timeout; Menu page uses deprecated `/restaurants/menu/all` instead of paginated `/api/v1/dishes`. |
| **M5** | **Web User & Mobile** | `RestaurantCard.tsx:42`, `RestaurantHero.tsx:26`, `favorites.tsx:138`, `restaurant/[id].tsx` | Web User compares `f.id` only (ignoring `_id`); Mobile has no Add-to-Favorite heart button on restaurant detail screen and `favorites.tsx` collections don't filter items. |
| **M6** | **Web User & Web Admin** | `Web User: AiTasteDnaCard.tsx`, `CartDrawer.tsx`, `BookingModal.tsx`; `Web Admin: settings/page.tsx`, `ai-insights/page.tsx`, `page.tsx:24-32`; `Mobile: ai-nutri.tsx`, `notifications.tsx` | Extensive hardcoded mock data / simulated `setTimeout` AI flows still wired into live UI pages (see Section 6). |
| **M7** | **Web User / Admin / Mobile** | All 3 clients | Zero token refresh implementation (`POST /api/v1/auth/refresh` exists on BE with `7d` refresh token rotation, yet none of the 3 clients call it; tokens expire after `1d` forcing manual re-login). |
| **M8** | **Mobile** | `app.json:15-22`, `src/lib/analytics/tracker.ts:22,109` | `app.json` omits `ios.bundleIdentifier`, `android.package`, and `android.usesCleartextTraffic` (required for HTTP LAN demo on Android 9+); `tracker.ts` auto-flushes `POST /interactions/batch` every 8s even when unauthenticated. |

### LOW (P3 — Documentation Drift, Dead Code & Minor Ergonomics)

| ID | Repo | Exact Reference | Finding |
| :--- | :--- | :--- | :--- |
| **L1** | **All 3 FE Repos** | `FE/README.md`, `Admin-FE/README.md`, `Admin-FE/AGENTS.md`, `Mobile/MOBILE_IMPLEMENTATION_ROADMAP.md` | Docs claim obsolete ports (`5000`, `3001`, `3000` for Admin), nonexistent `docs/` or `src/modules/` folders, or unimplemented Cloudinary/Docker setups. |
| **L2** | **Web Admin** | `package.json:8,26`, `AdminLayout.tsx:24-32`, `page.tsx:85,176` | `npm run start` lacks `-p 3002`; `/contacts` & `/settings` missing from sidebar; stray CJK `"管理"` in dashboard header; unused `@tanstack/react-query`; ESLint 8 vs ESLint 9 config mismatch. |
| **L3** | **Web User** | `src/lib/api/endpoints.ts`, `src/lib/constants/routes.ts`, `auth/callback/page.tsx` | Dead `API_ENDPOINTS`, dead `PROTECTED_ROUTES`, unused `NEXT_PUBLIC_GOOGLE_MAPS_KEY`/`API_SECRET_KEY`/`JWT_SECRET` in `.env.example`, and `useSearchParams()` in `auth/callback/page.tsx` without `<Suspense>`. |
| **L4** | **Mobile** | `index.tsx:177`, `ai-assistant.tsx:130-145`, `explore.tsx:18,23`, `ai-planner.tsx:47` | Navigation params `search` (to `explore`) and `district`/`budget` (to `ai-planner`) are silently dropped by target screens; `'Giá tốt'` filter pill is a no-op; hardcoded District 1 / Gò Vấp coordinates. |

---

## 3. Full-Stack API Compatibility Matrix (Verified Against Backend Gateway `:8080/api/v1`)

| Feature Domain | Verified Backend Route & Guard | Web User (`FE`) | Web Admin (`Admin-FE`) | Mobile (`origin/main`) |
| :--- | :--- | :--- | :--- | :--- |
| **Health** | `GET /health` (Public, Nginx) | Not called | Not called | Not called (`scripts/e2e.sh` only on unmerged branch) |
| **Register** | `POST /api/v1/auth/register` (`{ username, email, password }`, `201`, returns `{ token, accessToken, refreshToken, user }`) | **Compatible payload** (generates `username`); skips multi-tab broadcast | N/A | **BROKEN (`400`)**: sends `{ name, email, phone, password }` (missing `username`) |
| **Login** | `POST /api/v1/auth/login` (`{ email, password }`, `200`, returns `{ token, accessToken, refreshToken, user }`) | **Compatible** (bug when `rememberMe=false` -> `axiosClient` ignores `sessionStorage`) | **MISSING**: no `/login` page or call | **Compatible** (via `authStore.ts:49`, once base URL points to `:8080/api/v1`) |
| **Refresh / Logout** | `POST /api/v1/auth/refresh` (`{ userId, refreshToken }`), `POST /api/v1/auth/logout` (JWT) | **Unused** (refresh & server logout never called) | **Unused** (server logout never called) | **Unused** (refresh & server logout never called) |
| **Profile** | `GET/PATCH /api/v1/auth/profile` (JWT), `POST /api/v1/auth/avatar` (JWT -> now returns `:8080/uploads/...`) | Calls `GET/PATCH /auth/profile`, `POST /auth/avatar` | Calls `GET /auth/profile` only when `user` absent & `token` present | Never calls `GET /auth/profile`; `PATCH /auth/profile` sends `firstName` vs `name` |
| **OAuth** | `GET /api/v1/auth/google`, `GET /api/v1/auth/google/callback` (NO Facebook route) | Google OK (fix `:3001` fallback); **Facebook `404`** | N/A | N/A |
| **2FA** | `POST /api/v1/auth/2fa/generate` (JWT), `POST /api/v1/auth/2fa/enable` (JWT, `{ code }`), `POST /api/v1/auth/2fa/reset-password` (`{ email, totpCode, newPassword }`) | Calls `2fa/reset-password` (compatible) | N/A | `2fa/generate` & `2fa/reset-password` OK; **`2fa/enable` BROKEN (`400`)**: sends `{ totpCode }` instead of `{ code }` |
| **Restaurant List / Search / Nearby** | `GET /api/v1/restaurants` (`limit <= 100`), `GET /api/v1/restaurants/nearby` (Public) | SSR uses wrong env var (`NEXT_PUBLIC_API_URL` -> `:3001`); `rating=gte9/8to9` supported by BE | **BROKEN (`400`)**: sends `limit=150` (> `@Max(100)`) | Points to `:3001` on `origin/main`; `explore.tsx` calls `/restaurants/nearby` |
| **Restaurant Detail & Menu** | `GET /api/v1/restaurants/:id`, `GET /api/v1/restaurants/:id/dishes` (canonical), `GET /api/v1/restaurants/:id/menu` (deprecated) | Uses detail + legacy `/menu` (via `axios.ts` with no auth) | Uses deprecated `/restaurants/menu/all` + `limit=150` | Calls detail only; **never calls `/dishes` or `/menu`** |
| **Dish Discovery** | `GET /api/v1/dishes`, `GET /api/v1/dishes/:id` (Public, sanitized) | Not yet adopted | Not yet adopted (uses legacy `/restaurants/menu/all`) | Not yet adopted |
| **Food Recommendations** | `GET /api/v1/recommendations/food` (`QueryFoodRecommendationsDto`, hybrid + deterministic fallback), `GET /api/v1/restaurants/recommended`, `GET /api/v1/restaurants/weather-recommend` | Calls `/weather-recommend`; `getRecommendations` calls `/restaurants` instead of `/recommendations/food` | N/A | Calls `/weather-recommend` & legacy `/restaurants/recommended` |
| **AI Chat & Vision** | `POST /api/v1/restaurants/chat`, `POST /api/v1/restaurants/search-by-image` | `ai-nutri` calls `/search-by-image`; **GastroBot & ImageSearchModal bypass Gateway -> `127.0.0.1:5000` (broken)** | `AiCopilot` calls `/restaurants/chat` (on `:3001` default) | `ai-assistant` calls `/restaurants/chat`; `ai-nutri` is 100% mock |
| **Favorites** | `GET /api/v1/favorites` (JWT), `POST /api/v1/favorites/toggle` (JWT, `{ restaurant_id }`), `GET /api/v1/favorites/top` | Calls `GET /favorites` & `POST /favorites/toggle` (`id` vs `_id` mismatch in cards) | Calls `GET /favorites/top` (Dashboard & AI Insights) | Calls `GET /favorites` & `POST /favorites/toggle` (no add button on detail) |
| **Reviews** | `GET /api/v1/reviews/restaurant/:id`, `GET /api/v1/reviews/all`, `GET /api/v1/reviews/stats`, `POST /api/v1/reviews` (JWT), `PATCH/DELETE /api/v1/reviews/:id` (owner/admin), `POST /api/v1/reviews/migrate-sentiment` (Admin) | **Bug**: passes slugged `params.id` to `GET /reviews/restaurant/:id` & `POST /reviews` | Calls `all`, `stats`, `PATCH`, `DELETE`, `migrate-sentiment` (sentiment filter `POS/NEU/NEG` misses `POSITIVE/NEUTRAL/NEGATIVE`) | Calls `POST /reviews` only (never calls `GET /reviews/restaurant/:id`) |
| **Taste DNA & Interactions** | `GET/PATCH /api/v1/taste-dna/me` (JWT), `POST /api/v1/taste-dna/quiz` (JWT), `POST /api/v1/interactions/batch` | **Zero API calls** (`AiTasteDnaCard` is hardcoded mock) | N/A | Calls `GET/PATCH /taste-dna/me` & `POST /interactions/batch` |
| **Itinerary Lifecycle** | `POST /api/v1/itineraries/generate` (`prompt`, `"HH:MM"`, `lat`, `lng`, `routing_mode`), `GET /api/v1/itineraries`, `GET /:id`, `PATCH /:id/reorder` (`stop_ids`), `POST /:id/recalculate` (`routing_mode`), `POST /:id/stops` (`restaurant_id`), `DELETE /:id/stops/:stopId`, `PATCH /:id` (`status`), `DELETE /:id` (all JWT + fail-closed ownership); `GET /all` (Admin) | Sends ISO times & optional `prompt`; only calls `generate`, list, detail (no mutations) | Calls `GET /itineraries/all`, `PATCH /:id`, `DELETE /:id` (fails on `:3001` default; requires Gateway `:8080/api/v1`) | **`generate` BROKEN (`400`)**: sends Vietnamese string in `start_time`, omits `end_time`; detail mutations (`reorder`, `recalculate`, `stops`, `PATCH`, `DELETE`) use canonical `snake_case`! |
| **Admin Users & Contacts** | `GET/POST/DELETE /api/v1/users` (Admin), `GET/PATCH /api/v1/users/:id` (self/admin), `POST /api/v1/contacts` (Public), `GET/PATCH/DELETE /api/v1/contacts` (Admin) | Calls `POST /contacts` | Calls `GET/PATCH/DELETE /users` & `/contacts` (BE `owner`/`status` filter fixed in M12.0; `/contacts` missing from sidebar) | N/A |
| **Unsupported Endpoints** | Not implemented on Backend | `GET /notifications` (`404`), `PATCH /notifications/:id/read` (`404`), `GET /auth/facebook` (`404`) | None | `POST /reservations` (`404`) |

---

## 4. Auth, JWT Persistence, Expiry & RBAC Audit

- **Backend Token Policy (Verified):** Core issues HS256 JWTs (`issuer: gastrowise-auth`, `audience: gastrowise-api`, `accessToken` TTL `1d`, `refreshToken` TTL `7d` stored bcrypt-hashed with rotation on `POST /api/v1/auth/refresh`). Both Core and Planning independently verify JWTs.
- **Admin Permissions vs Backend Guards (Scope #8):**

| Admin Endpoint | Backend Authorization | Admin FE Behavior & Gap |
| :--- | :--- | :--- |
| `GET/POST/DELETE /api/v1/users` | `@Roles('admin')` ONLY | Shown to `owner` & `merchant` -> `403`. `AdminLayout` fails open when unauthenticated -> `401`. |
| `PATCH /api/v1/users/:id` | Self or `admin` (non-admin stripped of `role`/`status`) | Works for `admin`; fails `403` for `owner`. |
| `POST /api/v1/restaurants`, `PATCH /api/v1/restaurants/:id`, menu CRUD | `@Roles('admin', 'owner')` + fail-closed `assertRestaurantOwnership` | `owner` can only mutate restaurants where `restaurant.ownerId === actor.userId` and cannot modify `isVerified`/`isFeatured`; Admin FE UI does not filter restaurant list by `ownerId` or disable admin-only toggles for `owner`. |
| `DELETE /api/v1/restaurants/:id` | `@Roles('admin')` ONLY | Delete button shown to `owner` -> `403`. |
| `GET /api/v1/itineraries/all` | `@Roles('admin')` ONLY | Shown to `owner` -> `403`; fails `404` unless routed through Gateway `:8080`. |
| `GET/PATCH/DELETE /api/v1/contacts` | `@Roles('admin')` ONLY | Page exists (`src/app/contacts/page.tsx`) but is **omitted from sidebar**; `resolvedBy` in body is safely ignored by BE (derived from JWT). |
| `POST /api/v1/reviews/migrate-sentiment` | `@Roles('admin')` ONLY | Button shown to `owner` -> `403`. |

---

## 5. CORS, Env Vars & Multi-Platform Networking Audit

- **Nginx Gateway (`nginx/nginx.conf`):** Single authoritative CORS edge (`proxy_hide_header Access-Control-Allow-*` + `Vary: Origin`). Regex `~^https?://localhost(:[0-9]+)?$` and `~^https?://127\.0\.0\.1(:[0-9]+)?$` permits Web User (`:3000`), Web Admin (`:3002`), and Expo Web (`:8081`/`:19006`). **Live probe verified:** `Origin: http://localhost:3002` -> `HTTP 200`, single `ACAO=http://localhost:3002`, `ACAC=true`, `Vary=Origin`.
- **Direct NestJS Fallback (Fixed in M12.0):** Added `http://localhost:3002` to `defaultAllowedOrigins` in both Core and Planning `main.ts` and `.env.example` so non-Docker local dev also permits Web Admin.
- **Mobile Networking:**
  - iOS Simulator: `http://127.0.0.1:8080/api/v1`
  - Android Emulator: `http://10.0.2.2:8080/api/v1` (requires `usesCleartextTraffic: true` in `app.json` for release/dev-client Android builds)
  - Physical Device (Expo Go on Wi-Fi): `http://<HOST_LAN_IP>:8080/api/v1` (native requests send no browser `Origin` header, so CORS never blocks them; host firewall must permit TCP `8080`).

---

## 6. Obsolete Ports, Legacy Paths, Mock Data & Stale Docs Summary

- **Obsolete `:3001` references:** Web User SSR components & OAuth fallbacks (`AllRestaurantsSSR.tsx:8`, `FeaturedRestaurantsSSR.tsx:6`, `PersonalizedRecommendationsSSR.tsx:6`, `login/page.tsx:158,184`, `register/page.tsx:134,160`); Web Admin (`axios.ts:5,14,19`); Mobile `origin/main` (`.env.example:3`, `constants/index.ts:10,13`); Backend `auth.controller.ts:142` (**fixed in M12.0**).
- **Obsolete `:5000` browser calls:** Web User (`GastroBotWidget.tsx:53`, `ImageSearchModal.tsx:59`, `README.md:7,24`).
- **Wired mock data to watch during demo:**
  - Web User: `useFavoritesStore` pre-seeded fake favorites, `MOCK_ITINERARIES` fallback, `notification.api.ts` 3 fake notifications, `AiTasteDnaCard` static chart, `CartDrawer`/`BookingModal`/`RestaurantMenu` simulated AI, `GastroBotWidget`/`ImageSearchModal`/`ai-nutri` error fallbacks.
  - Web Admin: `activityChartData` 7-day chart (`page.tsx:24-32`), `settings/page.tsx` entire static mockup, `ai-insights/page.tsx` static cards/KPIs, `menu/page.tsx` simulated AI scan, `restaurants/page.tsx` simulated SEO generator.
  - Mobile: `ai-nutri.tsx` 100% mock, `notifications.tsx` 100% mock, `ai-planner.tsx` & `booking/[id].tsx` fake-success catch blocks, `itineraries.tsx`/`itinerary/[id].tsx`/`restaurant/[id].tsx` hardcoded fallbacks.

---

## 7. Minimal Evidence-Backed Backend Fixes Applied in M12.0

Only minimal, non-breaking fixes were applied in `KLTN-123-GastroWise-BE` (zero external repos modified):
1. `apps/core-service/src/main.ts`, `apps/planning-service/src/main.ts`, `.env.example`: Added `http://localhost:3002` (Web Admin) to `defaultAllowedOrigins` / `ALLOWED_ORIGINS` and documented `PUBLIC_GATEWAY_URL=http://localhost:8080`.
2. `apps/core-service/src/users/users.service.ts` + `users.service.spec.ts`: Fixed `findAll()` so `role=owner` matches `{ $in: ['owner', 'merchant'] }` instead of excluding canonical `'owner'` accounts, and honored `status=active|banned` filter sent by Admin FE.
3. `apps/core-service/src/auth/auth.controller.ts` + `auth.controller.spec.ts`: Replaced hardcoded `http://localhost:3001/uploads/avatars/...` with Gateway-configurable `${PUBLIC_GATEWAY_URL || 'http://localhost:8080'}/uploads/avatars/...`.

---

## 8. Actual Executed Tests & Real Outputs

| Check | Repo | Exact Command | Exit Code | Status | Real Output Summary |
| :--- | :--- | :--- | :---: | :---: | :--- |
| TypeScript check | BE | `npx tsc -p tsconfig.build.json --noEmit` | `0` | **PASS** | Zero errors |
| Shared / Core / Planning builds | BE | `npm run build:shared && npm run build:core && npm run build:planning` | `0` | **PASS** | Built cleanly |
| Microservices test suite | BE | `npm run test:microservices` | `0` | **PASS** | `40/40` suites, `311/311` tests (includes 3 new M12.0 tests) |
| E2E safety tests | BE | `npm run test:e2e:safety && npm run test:e2e:smoke:safety` | `0` | **PASS** | `9/9` + `10/10` PASS |
| Live Gateway Frontend E2E | BE | `E2E_CHECK_DOCKER=true npm run test:e2e:frontend` | `0` | **PASS** | `19/19` PASS (`0` FAIL), ephemeral cleanup `mongoDeletedUsers=2` |
| Live Admin CORS & Blocker Probes | BE Gateway `:8080` | `curl` probes against `:8080/api/v1/*` | `0` | **PASS** | `Origin: http://localhost:3002` -> `200` + single `ACAO`; `limit=150` -> `400`; `/notifications` -> `404`; `/reservations` -> `404`; `/auth/facebook` -> `404` |
| Web User TypeScript check | FE | `npx tsc --noEmit` | `0` | **PASS** | Zero TypeScript errors |
| Web Admin build / typecheck / browser run | Admin-FE | — | — | **NOT RUN** | `node_modules` not installed locally; not modified per audit scope |
| Mobile build / typecheck / Expo run | Mobile | — | — | **NOT RUN** | `node_modules` not installed locally; `origin/main` audited read-only via `git` |
