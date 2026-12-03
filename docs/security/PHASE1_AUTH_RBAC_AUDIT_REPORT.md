# GastroWise — Phase 1: Authentication & Authorization Audit Report

- **Date:** 2026-12-04
- **Mode:** Read-Only Audit (Zero application code modified; zero database/Atlas/email mutations)
- **Repositories Audited (all on `main`):**
  1. **Backend:** `maanxx/KLTN-123-GastroWise-BE`
  2. **User Web:** `maanxx/KLTN-123-GastroWise-FE` *(note: local repo directory for User Web)*
  3. **Admin FE:** `maanxx/KLTN-123-GastroWise-Admin-FE`
  4. **Mobile:** `maanxx/KLTN-123-GastroWise-Mobile`

---

## A. Executive Summary

- **Overall Readiness Verdict:** **NEEDS HARDENING BEFORE PRODUCTION**
- **Strengths:** Backend implements bcrypt password hashing (`pre('save')`), SHA-256 pre-digested bcrypt refresh-token rotation with `jti`, `timingSafeEqual` for OTP/internal keys, `crypto.randomInt` CSPRNG OTPs, fail-closed `JWT_SECRET` & CORS allowlists, and strict `Planning Service` itinerary ownership checks (`assertItineraryAccess`).
- **Critical & High Blockers:**
  1. **CRITICAL:** Any authenticated user can self-escalate to `admin` or self-unban via `PATCH /api/v1/auth/profile` (`UpdateUserDto` allows `role` and `status` and `AuthController.updateProfile` passes them directly to `findByIdAndUpdate`).
  2. **HIGH:** Banned users retain valid JWT access for up to 1 day; password reset (`resetPassword` / `resetPasswordWith2FA`) does not revoke refresh tokens; zero rate limiting on auth/OTP endpoints; `resetOtp` and `twoFactorSecret` are stored in plaintext in MongoDB.
  3. **Clients & Email:** None of the 3 clients implement `/auth/refresh` rotation; Web/Admin store JWTs in `localStorage`/`sessionStorage`; `super_admin` is missing from both Backend schema and Admin FE; Email delivery silently falls back to Ethereal in production and is incompatible with Resend SMTP without `SMTP_FROM` / Resend SDK support.

---

## B. Feature Matrix

| Feature | Backend (`BE`) | User Web (`FE`) | Admin FE (`Admin-FE`) | Mobile (`Mobile`) | Overall Status |
|---|---|---|---|---|---|
| Email/Password Register | Implemented | Implemented | N/A (Admin portal) | Partial (`phone` dropped) | **Partial** |
| Email/Password Login | Implemented | Implemented | Implemented | Partial (no 2FA challenge) | **Partial** |
| Google OAuth Login | Partial (tokens in URL) | Partial (tokens in query) | Missing | Missing | **Partial** |
| Logout | Implemented | Implemented | Implemented | Implemented | **Implemented** |
| JWT Access Token | Implemented (`1d`) | Implemented | Implemented | Implemented | **Implemented** |
| Refresh Token Rotation | Implemented (`POST /auth/refresh`) | Missing (endpoint unused) | Missing | Missing | **Partial** |
| Forgot Password (OTP) | Partial (plaintext OTP, no rate limit) | Implemented | Missing | Implemented | **Partial** |
| Reset Password (OTP) | Partial (no refresh revoke/ban check) | Implemented | Missing | Implemented | **Partial** |
| Email Verification (Register) | Missing | Missing | N/A | Missing | **Missing** |
| Two-Factor Auth (2FA TOTP) | Partial (no disable, plaintext secret) | Partial (reset only, no setup) | Missing | Partial (setup/reset, no disable) | **Partial** |
| Banned-Account Handling | Partial (login only, not `JwtStrategy`) | Redirects on 401 | Rejects at login; cached in SPA | Clears on 401/403 | **Partial** |
| RBAC (`super_admin` / `admin` / `owner` / `user`) | Partial (missing `super_admin`; `PATCH /auth/profile` vuln) | Missing | Partial (rejects `super_admin`, no middleware) | UI display only | **Partial / Vulnerable** |
| Rate Limiting & Brute-Force | Missing | N/A | N/A | N/A | **Missing** |

---

## C. API Contract Matrix (`api/v1`)

| Endpoint | Method | Request / DTO | Response | Client Usage |
|---|---|---|---|---|
| `/api/v1/auth/register` | `POST` | `RegisterDto` (`username`, `email`, `password` min 6, optional `phone`, `firstName`, `lastName`) | `{ accessToken, refreshToken, user }` | User Web (`useAuth.ts:21-27`), Mobile (`authStore.ts:133`, omits `phone`) |
| `/api/v1/auth/login` | `POST` | `LoginDto` (`email`, `password` min 6) | `{ accessToken, refreshToken, user }` | User Web, Admin FE (`login/page.tsx:78`), Mobile (`authStore.ts:112`) |
| `/api/v1/auth/google` | `GET` | `AuthGuard('google')` | Redirect to Google | User Web (`login/page.tsx:160`) |
| `/api/v1/auth/google/callback` | `GET` | OAuth callback | Redirect `${FRONTEND_URL}/auth/callback?accessToken=...&refreshToken=...` | User Web (`auth/callback/page.tsx:17-27`) |
| `/api/v1/auth/logout` | `POST` | Bearer JWT | `{ message }` | User Web, Admin FE, Mobile |
| `/api/v1/auth/refresh` | `POST` | `RefreshTokenDto` (`userId`, `refreshToken`) | `{ accessToken, refreshToken }` | **Unused by all 3 clients** |
| `/api/v1/auth/profile` | `GET` | Bearer JWT | Safe user object | User Web (`callback`), Admin FE (`AdminLayout`), Mobile (`checkAuth`) |
| `/api/v1/auth/profile` | `PATCH` | `UpdateUserDto` (**includes `role`, `status`**) | Updated user | Mobile (`profile/edit.tsx:37`) |
| `/api/v1/auth/avatar` | `POST` | `multipart/form-data` (`file`) | `{ avatarUrl }` | User Web / Mobile |
| `/api/v1/auth/forgot-password` | `POST` | `ForgotPasswordDto` (`email`) | `{ message }` | User Web, Mobile |
| `/api/v1/auth/reset-password` | `POST` | `ResetPasswordDto` (`email`, `otp`, `newPassword`) | `{ message }` | User Web, Mobile |
| `/api/v1/auth/2fa/generate` | `POST` | Bearer JWT | `{ secret, qrCodeUrl }` | Mobile (`two-factor.tsx:31`) |
| `/api/v1/auth/2fa/enable` | `POST` | `Enable2FADto` (`code`) | `{ message }` | Mobile (`two-factor.tsx:49`) |
| `/api/v1/auth/2fa/reset-password` | `POST` | `ResetPassword2FADto` (`email`, `totpCode`, `newPassword`) | `{ message }` | User Web, Mobile |
| `/api/v1/users/*` | `GET/POST/PATCH/DELETE` | Admin (`RolesGuard`) or Self (`:id`) | User(s) | Admin FE (`users/page.tsx`) |
| `/api/v1/itineraries/*` | `GET/POST/PATCH/DELETE` | Bearer JWT (`assertItineraryAccess`) + `GET /all` (`@Roles('admin')`) | Itinerary(s) | User Web, Admin FE (`/all`), Mobile |

---

## D. Prioritized Security Findings

### CRITICAL
1. **[C-1] Privilege Escalation & Self-Unban via `PATCH /api/v1/auth/profile`**
   - **Evidence:** `KLTN-123-GastroWise-BE/apps/core-service/src/auth/auth.controller.ts:100-108`, `auth.service.ts:378-384`, `users/dto/update-user.dto.ts:45-51`. `AuthController.updateProfile` passes `UpdateUserDto` (which allows `role` and `status`) directly to `findByIdAndUpdate` without stripping privileged fields.
   - **Impact:** Any authenticated user can self-promote to `admin` or set `status: 'active'`.
   - **Remediation:** Create a dedicated `UpdateProfileDto` omitting `role` and `status` (or strip them in `AuthService.updateProfile`). **Priority: P0.**

### HIGH
2. **[H-1] Banned Users Retain Access Until JWT Expiration (`1d`)**
   - **Evidence:** `apps/core-service/src/auth/jwt.strategy.ts:27-37`, `apps/planning-service/src/auth/jwt.strategy.ts:26-36`, `auth.service.ts:234`.
   - **Impact:** Banning an account does not block existing `1d` JWTs on Core or Planning.
   - **Remediation:** Check user `status !== 'banned'` in `Core` `JwtStrategy.validate()` (or via short-lived 15m access tokens + refresh revocation). **Priority: P1.**
3. **[H-2] Password Reset Does Not Revoke Existing Refresh Tokens**
   - **Evidence:** `apps/core-service/src/auth/auth.service.ts:532-536, 618-620` (`resetPassword` & `resetPasswordWith2FA` omit `hashedRefreshToken: null`).
   - **Impact:** Compromised `7d` refresh tokens survive password resets.
   - **Remediation:** Set `hashedRefreshToken: null` on every password reset. **Priority: P1.**
4. **[H-3] Missing Rate Limiting / Brute-Force Protection**
   - **Evidence:** No `@nestjs/throttler` in `package.json` or `auth.controller.ts`.
   - **Impact:** 6-digit OTPs/TOTPs and `/auth/login`, `/auth/forgot-password` can be brute-forced or abused for email bombing.
   - **Remediation:** Install `@nestjs/throttler` with strict per-IP/per-email limits on auth & OTP endpoints. **Priority: P1.**
5. **[H-4] Plaintext `resetOtp` and `twoFactorSecret` in MongoDB**
   - **Evidence:** `user.schema.ts:94-101`, `auth.service.ts:402-409, 555`.
   - **Impact:** DB dump or read access compromises active OTPs and 2FA TOTP seeds.
   - **Remediation:** Hash `resetOtp` (SHA-256/HMAC) and encrypt `twoFactorSecret` (AES-256-GCM). **Priority: P1.**
6. **[H-5] XSS Token Exposure in Web/Admin/Mobile-Web Storage**
   - **Evidence:** `KLTN-123-GastroWise-FE/src/lib/utils/storage.ts:6-61`, `KLTN-123-GastroWise-Admin-FE/src/shared/lib/auth.ts:96-97`, `KLTN-123-GastroWise-Mobile/src/lib/storage/authStorage.ts:5-27`.
   - **Impact:** Any XSS script can exfiltrate JWTs from `localStorage`/`sessionStorage`.
   - **Remediation:** Move Web/Admin tokens to `HttpOnly; Secure; SameSite=Lax` cookies or short-lived memory tokens + `HttpOnly` refresh cookie. **Priority: P1.**

### MEDIUM
7. **[M-1] Account Enumeration on Auth Endpoints** (`auth.service.ts:39-41, 81-83, 392-399, 506-508, 597-604`, `users.service.ts:201-203` — 404 vs 401 and explicit "Email không tồn tại").
8. **[M-2] Google OAuth Callback Exposes Tokens in URL Query String & Lacks `FRONTEND_URL` Validation** (`auth.controller.ts:52-65`, `KLTN-123-GastroWise-FE/src/app/auth/callback/page.tsx:17-18`).
9. **[M-3] Email Service Production Fallback & Resend Incompatibility** (`auth.service.ts:412-493` — Ethereal fallback in `NODE_ENV=production`, silent catch returning `200 OK`, missing `SMTP_FROM` needed by Resend SMTP, legacy `src/auth/auth.service.ts:334` logging preview URL).
10. **[M-4] Missing `banned` Check & Attempt Counter in `resetPassword` / `resetPasswordWith2FA`** (`auth.service.ts:501-542, 589-625`).
11. **[M-5] Unbounded Avatar Upload Size & Static Path Mismatch** (`auth.controller.ts:110-147` vs `main.ts:27`).
12. **[M-6] Missing `super_admin` Support & Client-Side-Only Route Guards** (`user.schema.ts:79`, `Admin-FE/src/shared/lib/auth.ts:12`, no `middleware.ts` in Web or Admin FE, `/settings` password form in Admin FE is mock UI, `phone` dropped on Mobile register).

### LOW & INFORMATIONAL
13. **[L-1] Unescaped `$regex` & Unbounded Pagination in `UsersService.findAll`** (`users.service.ts:78-90`).
14. **[L-2] `UsersController.create/findAll/remove` Return Mongoose Docs Directly** (`users.controller.ts:30-45, 102-107`).
15. **[I-1] Role Enum & JWT Expiry Mismatches** (`roles.enum.ts:4` `restaurant_owner` vs `user.schema.ts:79` `owner`; `auth.module.ts:22` `15m` vs `auth.service.ts:234` `1d` vs `planning-service` `7d`).

---

## E. Architecture & Email Provider Assessment

- **Target Auth Flow:** Short-lived access JWT (`15m`), `HttpOnly` refresh cookie (Web/Admin) or `SecureStore` refresh token (Mobile), silent `/auth/refresh` rotation interceptor on 401, OAuth short-lived one-time exchange code instead of query-string tokens, and centralized `UpdateProfileDto` + `super_admin` / granular `permissions[]` RBAC.
- **Resend Integration:** Resend can be integrated cleanly behind a dedicated `MailService` adapter (using `RESEND_API_KEY` HTTP API or `SMTP_FROM` + `smtp.resend.com` with `SMTP_USER=resend`) without changing `AuthService` business logic, while removing Ethereal fallback in `NODE_ENV=production` and failing closed on delivery error.

---

## F. Phased Implementation Roadmap

- **Phase 2 — Backend Auth Security Hardening:** Fix `[C-1]` (`UpdateProfileDto`), `[H-1]`–`[H-4]` (ban check in `JwtStrategy`, revoke `hashedRefreshToken` on password reset, `@nestjs/throttler`, hash OTP & encrypt 2FA secret), `[M-1]`–`[M-5]` (generic errors, OAuth exchange code + `FRONTEND_URL` allowlist, upload limits).
- **Phase 3 — Email Verification & Resend Integration:** Add `isEmailVerified` + verification OTP/link on registration, introduce `MailService` with Resend support and `SMTP_FROM`, disable Ethereal in production, fail closed on mail error.
- **Phase 4 — Frontend Auth Integration:** Add silent `/auth/refresh` rotation in User Web, Admin FE, and Mobile; consolidate User Web's 3 Axios clients; fix Mobile `register` `phone` + 2FA login challenge; wire Admin FE `/settings` password change; add Next.js `middleware.ts` & route guards.
- **Phase 5 — Super Admin / Admin RBAC Integration:** Align `super_admin`, `admin`, `owner`/`restaurant_owner`, `user` across `user.schema.ts`, `RolesGuard`, and `Admin-FE/src/shared/lib/auth.ts`; add granular permissions array & audit logging.
- **Phase 6 — Cross-Platform Integration & Security Testing:** Automated E2E tests for privilege escalation, OTP brute-force, refresh rotation, banned-user revocation, and cross-client OAuth/2FA flows.

---

## G. Production Readiness

- **Verified in Source Code:** Password hashing, refresh token `jti` + SHA-256/bcrypt rotation, `timingSafeEqual`, CORS origin allowlist, `Planning Service` ownership checks (`assertItineraryAccess`).
- **Requires Fixing & Staging/Production Verification Before Go-Live:** `[C-1]` profile privilege escalation, rate limiting (`@nestjs/throttler`), banned-user JWT revocation, Resend/SMTP production email delivery, client `/auth/refresh` rotation, and `super_admin` RBAC enforcement.
