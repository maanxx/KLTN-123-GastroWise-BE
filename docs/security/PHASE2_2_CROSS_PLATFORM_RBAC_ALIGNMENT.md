# GastroWise — Phase 2.2 Cross-Platform RBAC Alignment

**Baseline:** Latest `main` across all 4 repositories following PR #46 (`9ffb59a` on `KLTN-123-GastroWise-BE`).

## 1. Canonical Role Policy & Backward-Compatible Mapping

| Role Value | Status | Scope & Authority | Legacy / Alias Compatibility |
| :--- | :--- | :--- | :--- |
| `super_admin` | Active (Canonical) | Highest system-level authority. Accesses all `@Roles('admin', ...)` and `@Roles('super_admin')` routes; can create, modify, delete, and assign `super_admin` and `admin`. Does **not** bypass business-only `@Roles('owner')` routes lacking `'admin'`, and does **not** inherit `ownerId` on restaurant creation. | None |
| `admin` | Active (Canonical) | Manages end users and authorized business/system operations (`@Roles('admin', ...)`). Cannot create, promote, modify, or delete `super_admin` accounts. | None |
| `owner` | Active (Canonical DB / API) | Manages only restaurants and menu items they own (`restaurant.ownerId === userId`). Cannot access admin-only routes (`/users`, `/itineraries`, `/contacts`, `/restaurants/recommender/sync-cf`, `/restaurants/data-quality/validate`, `DELETE /restaurants/:id`, `POST /reviews/migrate-sentiment`). | `merchant`: supported as query filter alias in `UsersService.findAll` (`{ $in: ['owner', 'merchant'] }`). `restaurant_owner`: preserved in `UserRole.RESTAURANT_OWNER` (`libs/shared/src/enums/roles.enum.ts`) without forced DB migration. |
| `user` | Active (Canonical Default) | Normal end user. Public registration always forces `role: 'user'`. Can only view/edit own profile (`PATCH /auth/profile`, `GET/PATCH /users/:id` self) and own itineraries/favorites/reviews. | None |

**Compatibility Note:** Active MongoDB documents, `UserSchema`, `CreateUserDto`, `UpdateUserDto`, `@Roles('admin', 'owner')`, and `Admin-FE` all standardize on `'owner'` as the persisted business-owner role value. Existing `'owner'` records are preserved untouched with zero database migration.

## 2. Cross-Platform Role-Permission Matrix

| Feature / Endpoint | `user` | `owner` | `admin` | `super_admin` | Source of Truth |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Login (`POST /auth/login`) & Profile (`GET /auth/profile`) | Allowed (Web/Mobile) | Allowed (Admin FE / Web / Mobile) | Allowed (Admin FE / Web / Mobile) | Allowed (Admin FE / Web / Mobile) | BE `AuthController` + Admin FE `ALLOWED_PORTAL_ROLES` |
| Self Profile Update (`PATCH /auth/profile`) | Allowed (allowlisted fields; `role`/`status` rejected) | Same | Same | Same | BE `UpdateProfileDto` + `UsersService.updateProfile` |
| Public Register (`POST /auth/register`) | Forces `role: 'user'` | N/A | N/A | N/A | BE `AuthService.register` |
| User List / Create / Update / Delete (`/users*`) | `GET/PATCH :id` self only (`role`/`status` stripped) | `GET/PATCH :id` self only | Allowed except `super_admin` targets/assignment | Full access incl. `super_admin` | BE `UsersController` + Admin FE `canManageTargetUser` / `getAssignableRoles` |
| Restaurant Create / Update & Menu CRUD | Denied (`403`) | Own restaurants only (`ownerId === userId`) | All restaurants | All restaurants (no `ownerId` auto-assigned) | BE `RestaurantsController` + `RestaurantsService.assertRestaurantOwnership` |
| Restaurant Delete / Sync CF / Data Quality Validate | Denied (`403`) | Denied (`403`) | Allowed | Allowed | BE `RestaurantsController` (`@Roles('admin')`) |
| Reviews Moderation (`PATCH/DELETE /reviews/:id`, `migrate-sentiment`) | Own reviews only | Own reviews only | All reviews + `migrate-sentiment` | All reviews + `migrate-sentiment` | BE `ReviewsController` + Admin FE `/reviews` |
| Itineraries (`GET/PATCH/DELETE /itineraries/:id`, `GET /itineraries/admin/all`) | Own itineraries only | Own itineraries only | All itineraries | All itineraries | BE `ItinerariesController` + `ItinerariesService.assertItineraryAccess` |
| Contacts (`GET/PATCH/DELETE /contacts*`) & Interactions Admin | Denied (`403`) | Denied (`403`) | Allowed | Allowed | BE `ContactsController`, `InteractionsController` |

## 3. Confirmed Cross-Platform Defects & Minimal Fixes

1. **Admin FE (`KLTN-123-GastroWise-Admin-FE`)**:
   - **High:** `ALLOWED_PORTAL_ROLES = ['admin', 'owner']` and `isAdminRole` blocked `'super_admin'` at login and in `AdminLayout`, while `AdminLayout` labeled `'admin'` as `'Super Admin'`. Updated `auth.ts`, `AdminLayout.tsx`, and `login/page.tsx` to admit `super_admin` and distinguish `Super Admin` vs `Quản trị viên (Admin)` vs `Chủ Nhà Hàng (Owner)`.
   - **High:** `/users` (`src/app/users/page.tsx`) lacked `'super_admin'` in role types, filter options, badges, admin counters, and Edit Role modal, and exposed Edit/Lock/Delete buttons on `super_admin` rows to `admin` callers. Added `canManageTargetUser` and `getAssignableRoles` guards matching backend `UsersController`.
   - **Low (Defense-in-Depth):** Added `if (!isAdmin) return;` checks to `handleToggleStatus`, `handleToggleFeatured`, and `handleDeleteReview` in `src/app/reviews/page.tsx`.
2. **Mobile (`KLTN-123-GastroWise-Mobile`)**:
   - **Low:** `src/app/(tabs)/profile.tsx` role badge mapped `'super_admin'` and `'restaurant_owner'` to `'Khách hàng VIP'`. Updated badge rendering to recognize `'super_admin'` and `'restaurant_owner'`.
3. **User Web (`KLTN-123-GastroWise-FE`)**:
   - Consumer-only client with no admin/owner routes and no role mismatches against backend policy. Preserved untouched.

## 4. Remaining Risks & Follow-Ups

- **Admin FE client-side `localStorage` auth**: Admin FE enforces route guards client-side via `AdminLayout` (`localStorage` token) without Next.js server `middleware.ts`. Backend `JwtAuthGuard` + `RolesGuard` remain the authoritative security boundary.
- **Owner-filtered views in Admin FE**: `/restaurants`, `/menu`, and `/reviews` fetch shared lists and rely on backend `403` ownership checks for unowned restaurants; adding `?ownerId=me` filtering is a future UX enhancement.
- **Role alias `restaurant_owner`**: If `restaurant_owner` accounts are ever created in MongoDB without migrating to `owner`, `UserSchema`, `UpdateUserDto`, `RestaurantsController`, and `Admin-FE` `ALLOWED_PORTAL_ROLES` would need explicit inclusion or an alias normalization plan.
