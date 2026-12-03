# GastroWise — Phase 2.1: Backend Authentication Security Hardening

**Repository:** `maanxx/KLTN-123-GastroWise-BE`
**Base Baseline:** `main` (`6b1a4fb`, post-PR #46 & PR #47)

---

## 1. Remediation Status Overview

| Finding | Status | Summary of Implementation |
| :--- | :--- | :--- |
| **[C-1]** Profile privilege escalation & `super_admin` RBAC | **Fixed (PR #46 / PR #47)** | Dedicated `UpdateProfileDto`, field allowlisting in `UsersService.updateProfile`, `super_admin` alignment across BE & Admin FE. |
| **[H-1]** Banned accounts retain JWT access | **Fixed (Phase 2.1)** | `Core` `JwtStrategy` validates live `status === 'active'` via `UsersService.findOne`; `Planning` `JwtStrategy` validates live status via `CoreApiClient.getUserAuthStatus` (`GET /api/v1/internal/users/:id/auth-status`, protected by `InternalAuthGuard`). |
| **[H-2]** Password reset leaves refresh tokens valid | **Fixed (Phase 2.1)** | `AuthService.resetPassword` and `AuthService.resetPasswordWith2FA` atomically set `hashedRefreshToken: null` and block banned accounts. |
| **[H-3]** Missing auth/OTP rate limiting | **Fixed (Phase 2.1)** | Added `AuthRateLimitGuard` + `@AuthRateLimit` on `register`, `login`, `forgot-password`, `reset-password`, `2fa/generate`, `2fa/enable`, and `2fa/reset-password`. Returns HTTP `429 Too Many Requests` + `Retry-After`. |
| **[H-4]** Plaintext `resetOtp` & `twoFactorSecret` at rest | **Fixed (Phase 2.1)** | `resetOtp` stored as `hmac-sha256:<hex>` (`timingSafeEqual`); `twoFactorSecret` encrypted with AES-256-GCM (`enc:v1:<iv>:<tag>:<ciphertext>`) using `AUTH_ENCRYPTION_KEY`. |
| **[H-5]** Web/Admin `localStorage` JWT storage | **Open** | Deferred to frontend HttpOnly cookie / BFF session migration. |
| **[M-1]–[M-5]** Account enumeration, OAuth query tokens, Email Prod fallback, upload size limits | **Open** | Scheduled for subsequent hardening / Phase 3 Email & OAuth integration. |

---

## 2. Encryption Key Lifecycle (`AUTH_ENCRYPTION_KEY` & Key-Ring Rotation)

- **Primary Variable:** `AUTH_ENCRYPTION_KEY` (required for OTP HMAC hashing and 2FA AES-256-GCM encryption/decryption).
- **Previous Keys Variable:** `AUTH_ENCRYPTION_PREVIOUS_KEYS` (optional comma-separated list of retired 32-byte keys for zero-downtime TOTP secret decryption during rotation).
- **Format:** Exactly **32 bytes**, encoded as **64 hexadecimal characters** or **32-byte base64**.
- **Generation:**
  ```bash
  openssl rand -hex 32
  ```
- **Startup Validation (Fail Fast):** `AuthModule.onModuleInit()` calls `parseAuthEncryptionKeyRing(...)` during Core Service bootstrap and fails immediately if `AUTH_ENCRYPTION_KEY` is missing/invalid or if any entry in `AUTH_ENCRYPTION_PREVIOUS_KEYS` is invalid.
- **Backup & Recovery:** Store `AUTH_ENCRYPTION_KEY` in the deployment platform's encrypted secret manager (e.g., Render Environment / Vault) and maintain an offline encrypted backup. Never commit secrets to Git. If the active key is lost without backup, existing `enc:v1:` TOTP secrets cannot be decrypted and affected users must go through an admin-verified 2FA reset.
- **Zero-Downtime Key Rotation Procedure:**
  1. Generate `NEW_KEY` (`openssl rand -hex 32`).
  2. Set `AUTH_ENCRYPTION_PREVIOUS_KEYS=<OLD_KEY>` (or append `<OLD_KEY>` to the existing comma-separated list) and update `AUTH_ENCRYPTION_KEY=<NEW_KEY>`.
  3. Restart Core Service. New 2FA secrets and OTPs use `NEW_KEY`; existing `enc:v1:` 2FA secrets decrypt seamlessly via `AUTH_ENCRYPTION_PREVIOUS_KEYS` and automatically re-encrypt under `NEW_KEY` on `enable2FA` / `resetPasswordWith2FA`.
  4. Once all active `enc:v1:` secrets have rotated (or after an offline re-encryption batch), remove `<OLD_KEY>` from `AUTH_ENCRYPTION_PREVIOUS_KEYS`.

---

## 3. Legacy Data Compatibility

- **2FA TOTP Secrets:** Existing MongoDB user documents with unprefixed plaintext Base32 `twoFactorSecret` values continue to verify without silently locking users out, and are automatically upgraded to `enc:v1:...` ciphertext upon `enable2FA` or `resetPasswordWith2FA`.
- **Password Reset OTPs:** Newly issued OTPs are stored as `hmac-sha256:<hex>`. Existing unprefixed 6-digit OTPs remain verifiable via `timingSafeEqual` during their 15-minute TTL window.
- **No Production DB Migration Executed:** Zero records were modified in MongoDB Atlas or any live database.

---

## 4. Rate-Limit Policy & Deployment Limitations

| Endpoint | Window | Limit | Tracking Keys |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/auth/login` | 15 min | 10 | Client IP + normalized `email` |
| `POST /api/v1/auth/register` | 15 min | 5 | Client IP + normalized `email` |
| `POST /api/v1/auth/forgot-password` | 15 min | 5 | Client IP + normalized `email` |
| `POST /api/v1/auth/reset-password` | 15 min | 5 (strict) | Client IP + normalized `email` |
| `POST /api/v1/auth/2fa/generate` | 15 min | 10 | Client IP + authenticated `userId` |
| `POST /api/v1/auth/2fa/enable` | 15 min | 5 (strict) | Client IP + authenticated `userId` |
| `POST /api/v1/auth/2fa/reset-password` | 15 min | 5 (strict) | Client IP + normalized `email` |

**Deployment Limitation & Safety Recommendation:** `AuthRateLimitGuard` uses an in-memory per-process `Map`. In a single-instance deployment (such as Render single-service), this enforces limits reliably; in a multi-instance horizontally scaled deployment, per-process counters are **not** globally synchronized (an attacker could multiply attempts by the number of instances). `AuthModule.onModuleInit()` logs a warning in `NODE_ENV=production` when `REDIS_URL` is unset. Before scaling Core Service beyond one instance, configure a shared store (e.g., Redis) for `AuthRateLimitGuard`.
