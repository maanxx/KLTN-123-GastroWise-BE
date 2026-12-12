# Local demo accounts

`npm run seed:demo-accounts` creates one account per role on a **local** MongoDB, plus a small set of owner restaurants, so each role can be tested by hand or by script. Use it for local demos and role testing only. It refuses every non-local target.

No password is stored in this repository. You choose the password and give it through `GASTROWISE_DEMO_PASSWORD`. Every demo account uses that value.

## Accounts

| Key | Email | Stored role | Permissions |
|---|---|---|---|
| `super_admin` | `super-admin@demo.gastrowise.test` | `super_admin` | all (implicit) |
| `admin_none` | `admin-none@demo.gastrowise.test` | `admin` | none |
| `admin_analytics` | `admin-analytics@demo.gastrowise.test` | `admin` | `analytics.read` |
| `admin_reviews` | `admin-reviews@demo.gastrowise.test` | `admin` | `reviews.read` |
| `admin_full` | `admin-full@demo.gastrowise.test` | `admin` | every permission in `ADMIN_PERMISSIONS` |
| `owner_a` | `owner-a@demo.gastrowise.test` | `owner` | none |
| `owner_b` | `owner-b@demo.gastrowise.test` | `owner` | none |
| `user_demo` | `user-demo@demo.gastrowise.test` | `user` | none |
| `reviewer_1..3` | `reviewer-<n>@demo.gastrowise.test` | `user` | none (authors of the seeded reviews) |

Usernames are `demo_<key>`.

**Owner role.** Owners are stored as `owner`. The User schema accepts only `user`, `owner`, `admin` and `super_admin`. `restaurant_owner` exists in the `UserRole` enum but cannot be saved, and the owner APIs check `@Roles('owner')`.

**super_admin.** The account is written directly into the local database by this script. There is no public way to create it: `POST /auth/register` always stores `role: 'user'`. The repository has no bootstrap for a production super_admin; that is a separate decision.

## Seeded owner data

| Restaurant | Owner | Status | Reviews (by status) |
|---|---|---|---|
| A1 | owner_a | open | active, hidden, pending |
| A2 | owner_a | open | active |
| A3 | owner_a | **pending** | none |
| B1 | owner_b | open | active, hidden |
| B2 | owner_b | open | active |

- **Dishes.** The seed adds 12 dishes with empty images (no stock photos).
- **Ratings.** Ratings and `reviewsCount` are computed from the active reviews.
- **Saved counts.** `savedRestaurants` gives `/favorites/top` real counts: A1 = 3, A2 = 1, B1 = 2.
- **Sentiment.** Reviews carry no sentiment label, so the AI scan has real work to do.

## Safety rules (enforced by the script)

- The URI must be `mongodb://` on `localhost`, `127.0.0.1` or `::1`. `mongodb+srv`, `*.mongodb.net`, multi-host URIs and Docker host names are refused.
- The database names must be exactly `gastro_core_test` and `gastro_planning_test`.
- `NODE_ENV=production` is refused, and there is no Atlas mode.
- **No `.env` loading.** The script reads `process.env` only and never loads a `.env` file.
- **Password rules.** The password must be at least 12 characters, with no leading or trailing spaces. Errors and the report never echo the password or any hash.
- **Existing accounts.** The script refuses to run if a non-demo user already owns a demo email or username.

## Set the password

Pick your own password (12+ characters). Either export it in the shell that runs the seed, or keep it in a private file outside every repository:

```sh
mkdir -p ~/.config/gastrowise
umask 077
printf "export GASTROWISE_DEMO_PASSWORD='%s'\n" 'your-own-password' > ~/.config/gastrowise/demo-password.env
source ~/.config/gastrowise/demo-password.env
```

Never put it in `.env`, `.env.example`, a commit or a document.

## Run

```sh
# 1. A local MongoDB only for the demo (never the shared dev or Atlas database)
docker run -d --name gw-demo-mongo -p 127.0.0.1:27130:27017 -v gw-demo-mongo-data:/data/db mongo:7.0

# 2. Target it explicitly
export MONGODB_URI_CORE=mongodb://127.0.0.1:27130 MONGODB_URI_PLANNING=mongodb://127.0.0.1:27130
export CORE_DB_NAME=gastro_core_test PLANNING_DB_NAME=gastro_planning_test

# 3. Optional catalog (30 restaurants, 12 users, reviews, itineraries)
npm run seed:demo -- --env=local --apply

# 4. Role accounts: dry run first, then apply
npm run seed:demo-accounts
npm run seed:demo-accounts -- --apply
```

- **Re-running.** Running the seed again is safe.
  - Role, permissions and status are reset to the values above.
  - The password hash only changes when `GASTROWISE_DEMO_PASSWORD` changes; this also clears the stored refresh token.
  - Existing data is kept.
- **`--reset`.** Deletes the demo restaurants, dishes and reviews, and the favorites, interactions, taste DNA and itineraries of the demo accounts, then seeds again. Nothing else is touched.

Start Core and Planning against the same database (`CORE_DB_NAME`, `PLANNING_DB_NAME`) and log in with the emails above.

## Known limits for local demos

- **Login limiter.** The limiter allows 10 attempts per 15 minutes per IP and per email, and it counts successful logins too. Switching between many roles from one machine hits `429`. Restarting Core clears it (in memory).
- **`seed:demo` passwords.** `seed:demo` (step 3) gives its 12 catalog users a fixed password that is already in the repository history. Treat those users as public and do not seed them anywhere shared.
