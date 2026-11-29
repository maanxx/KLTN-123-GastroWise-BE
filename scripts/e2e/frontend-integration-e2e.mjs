#!/usr/bin/env node
/**
 * GastroWise M11.2 — Frontend Web & Mobile Integration E2E Suite (Flows A–D + Gateway CORS)
 *
 * Strictly local-only: delegates preflight validation to shared M10.12/M10.11.2 guard.
 * Exercises actual API Gateway routes (http://127.0.0.1:8080/api/v1):
 *   - Gateway CORS single-header & preflight verification
 *   - Flow A: Restaurant Discovery (list, keyword, location+budget, detail, menu)
 *   - Flow B: Dish Discovery (list, search/filter, detail, zero internal metadata leak)
 *   - Flow C: Food Recommendations (hybrid AI, dietary/budget, invalid 400)
 *   - Flow D: Authenticated Itinerary Lifecycle (login, profile, generate, list/retrieve,
 *             reorder via stop_ids, recalculate via routing_mode, add via restaurant_id,
 *             remove stop, status update, ownership denial 403, unauth 401, delete & cleanup)
 *
 * Usage:
 *   npm run test:e2e:frontend
 *   E2E_CHECK_DOCKER=true npm run test:e2e:frontend
 */

import { randomBytes } from 'node:crypto';
import {
  DEFAULT_E2E_BASE_URL,
  assertSafeLocalE2eEnvironment,
  cleanupEphemeralTestData,
  createEphemeralTestUser,
  httpRequest,
  signTestJwt,
} from './fixtures/itinerary-e2e.fixtures.mjs';

const BASE_URL = (process.env.E2E_BASE_URL || DEFAULT_E2E_BASE_URL).replace(
  /\/+$/,
  '',
);
const CHECK_DOCKER = process.env.E2E_CHECK_DOCKER === 'true';

const results = [];

function assert(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}

async function runCheck(flow, name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({
      flow,
      name,
      status: 'PASS',
      durationMs: Date.now() - started,
      detail: detail || 'ok',
    });
  } catch (err) {
    results.push({
      flow,
      name,
      status: 'FAIL',
      durationMs: Date.now() - started,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

async function main() {
  assertSafeLocalE2eEnvironment(BASE_URL);
  const runId = `${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  console.log(
    `\n[M11.2 Frontend Integration E2E] Gateway: ${BASE_URL} | Docker cleanup: ${CHECK_DOCKER} | Run: ${runId}\n`,
  );

  const testUsers = [];
  const createdItineraries = [];

  let sampleRestaurantId = null;
  let sampleDishId = null;
  let localCandidates = [];
  let userA = null;
  let userB = null;
  let itineraryId = null;
  let stops = [];

  try {
    // =========================================================================
    // GATEWAY & CORS (WEB NEXT.JS + MOBILE)
    // =========================================================================
    await runCheck('Gateway & CORS', 'Whitelisted Web origin receives single Access-Control-Allow-Origin header', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/restaurants?page=1&limit=1', {
        headers: { Origin: 'http://localhost:3000' },
      });
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      const acao = res.headers.get('access-control-allow-origin');
      const acac = res.headers.get('access-control-allow-credentials');
      const vary = res.headers.get('vary') || '';
      assert(
        acao === 'http://localhost:3000',
        `Expected single Access-Control-Allow-Origin "http://localhost:3000", got "${acao}"`,
      );
      assert(
        acac === 'true',
        `Expected single Access-Control-Allow-Credentials "true", got "${acac}"`,
      );
      assert(
        vary.toLowerCase().includes('origin'),
        `Expected Vary to include Origin, got "${vary}"`,
      );
      return `HTTP 200 (ACAO=${acao}, ACAC=${acac}, Vary=${vary})`;
    });

    await runCheck('Gateway & CORS', 'OPTIONS preflight for authenticated POST returns 204 with single CORS headers', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/itineraries/generate', {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:3000',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization,Content-Type',
        },
      });
      assert(res.status === 204, `Expected 204 preflight, got ${res.status}`);
      assert(
        res.headers.get('access-control-allow-origin') === 'http://localhost:3000',
        `Unexpected preflight ACAO: ${res.headers.get('access-control-allow-origin')}`,
      );
      assert(
        (res.headers.get('access-control-allow-headers') || '').includes('Authorization'),
        'Authorization missing from Access-Control-Allow-Headers',
      );
      return 'HTTP 204 No Content (single ACAO + Authorization allowed)';
    });

    await runCheck('Gateway & CORS', 'Disallowed foreign Origin receives no CORS allow headers and does not trigger 500', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/restaurants?page=1&limit=1', {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert(res.status !== 500, `Foreign Origin triggered server 500: ${res.text}`);
      const acao = res.headers.get('access-control-allow-origin');
      const acac = res.headers.get('access-control-allow-credentials');
      const acam = res.headers.get('access-control-allow-methods');
      const acah = res.headers.get('access-control-allow-headers');
      assert(!acao, `Disallowed origin received ACAO: ${acao}`);
      assert(!acac, `Disallowed origin received ACAC: ${acac}`);
      assert(!acam, `Disallowed origin received ACAM: ${acam}`);
      assert(!acah, `Disallowed origin received ACAH: ${acah}`);
      return `HTTP ${res.status} (all Access-Control-* omitted, no 500)`;
    });

    await runCheck('Gateway & CORS', 'Lookalike squatting Origin OPTIONS preflight is denied with 403 and no CORS headers', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/auth/login', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://gastrowise-attacker.vercel.app',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization,Content-Type',
        },
      });
      assert(res.status === 403, `Expected 403 for disallowed preflight, got ${res.status}`);
      assert(
        !res.headers.get('access-control-allow-origin'),
        `Disallowed preflight received ACAO: ${res.headers.get('access-control-allow-origin')}`,
      );
      assert(
        !res.headers.get('access-control-allow-credentials'),
        `Disallowed preflight received ACAC: ${res.headers.get('access-control-allow-credentials')}`,
      );
      assert(
        (res.headers.get('vary') || '').toLowerCase().includes('origin'),
        `Expected Vary: Origin on 403 preflight, got "${res.headers.get('vary')}"`,
      );
      return 'HTTP 403 Forbidden (lookalike origin blocked; zero Access-Control-* headers)';
    });

    // =========================================================================
    // FLOW A — RESTAURANT DISCOVERY
    // =========================================================================
    await runCheck('Flow A: Restaurant', '1. List restaurants with canonical pagination meta & DTO fields', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/restaurants?page=1&limit=10');
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(Array.isArray(res.json?.data) && res.json.data.length >= 2, 'Expected >= 2 restaurants');
      assert(
        res.json?.meta?.page === 1 &&
          res.json?.meta?.limit === 10 &&
          typeof res.json?.meta?.total === 'number' &&
          typeof res.json?.meta?.totalPages === 'number',
        'Invalid pagination meta',
      );
      const first = res.json.data[0];
      assert(
        typeof first.id === 'string' &&
          typeof first.name === 'string' &&
          typeof first.tenQuan === 'string' &&
          typeof first.address === 'string' &&
          typeof first.rating === 'number' &&
          Array.isArray(first.cuisineTypes),
        'Restaurant DTO missing expected canonical fields',
      );
      localCandidates = res.json.data;
      sampleRestaurantId = first.id;
      return `HTTP 200 (total=${res.json.meta.total}, returned=${res.json.data.length})`;
    });

    await runCheck('Flow A: Restaurant', '2. Search restaurants by keyword', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/restaurants?search=Ph%E1%BB%9F&page=1&limit=5');
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(res.json?.data?.length >= 1, 'Expected >= 1 match for keyword "Phở"');
      return `HTTP 200 (matches=${res.json.data.length})`;
    });

    await runCheck('Flow A: Restaurant', '3. Filter restaurants by location (city=hcmc) and budget (maxPrice=100000)', async () => {
      const res = await httpRequest(BASE_URL, '/api/v1/restaurants?city=hcmc&maxPrice=100000&page=1&limit=10');
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(Array.isArray(res.json?.data) && res.json.data.length >= 1, 'Expected filtered HCMC restaurants');
      return `HTTP 200 (matches=${res.json.data.length})`;
    });

    await runCheck('Flow A: Restaurant', '4. Retrieve restaurant detail by ID', async () => {
      const res = await httpRequest(BASE_URL, `/api/v1/restaurants/${sampleRestaurantId}`);
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(res.json?.id === sampleRestaurantId && res.json?._id === sampleRestaurantId, 'Restaurant ID mismatch');
      assert(!res.text.includes('ingestionBatchId') && !res.text.includes('ownerId'), 'Internal fields leaked');
      return `HTTP 200 (${res.json.tenQuan})`;
    });

    await runCheck('Flow A: Restaurant', '5. Retrieve restaurant menu (canonical /dishes + sanitized legacy /menu)', async () => {
      const dishesRes = await httpRequest(BASE_URL, `/api/v1/restaurants/${sampleRestaurantId}/dishes?page=1&limit=10`);
      assert(dishesRes.status === 200, `Expected 200 on /dishes, got ${dishesRes.status}`);
      assert(
        Array.isArray(dishesRes.json?.data) &&
          typeof dishesRes.json?.meta?.total === 'number' &&
          dishesRes.json.data.every((d) => d.restaurantId === sampleRestaurantId),
        'Invalid paginated /dishes structure or cross-restaurant leakage',
      );
      const legacyRes = await httpRequest(BASE_URL, `/api/v1/restaurants/${sampleRestaurantId}/menu`);
      assert(legacyRes.status === 200, `Expected 200 on legacy /menu, got ${legacyRes.status}`);
      assert(Array.isArray(legacyRes.json), 'Expected legacy /menu to return an array');
      assert(
        legacyRes.headers.get('deprecation') === 'true' &&
          legacyRes.headers.get('x-legacy-endpoint') === 'true',
        'Expected Deprecation and X-Legacy-Endpoint headers on legacy /menu',
      );
      assert(
        !legacyRes.text.includes('sourceMetadata') && !legacyRes.text.includes('externalSourceId'),
        'Internal provenance leaked in legacy /menu response',
      );
      return `HTTP 200 (canonical=${dishesRes.json.data.length}, legacy=${legacyRes.json.length}, sanitized=true)`;
    });

    // =========================================================================
    // FLOW B — DISH DISCOVERY
    // =========================================================================
    await runCheck('Flow B: Dish', '1-2. List, search, filter, and sort dishes', async () => {
      const listRes = await httpRequest(
        BASE_URL,
        '/api/v1/dishes?minPrice=10000&maxPrice=100000&isAvailable=true&sortBy=price&order=asc&page=1&limit=10',
      );
      assert(listRes.status === 200, `Expected 200, got ${listRes.status}`);
      assert(listRes.json?.data?.length >= 1, 'Expected >= 1 dish');
      assert(
        typeof listRes.json?.meta?.total === 'number' && listRes.json?.meta?.page === 1,
        'Invalid dish pagination meta',
      );
      for (let i = 1; i < listRes.json.data.length; i += 1) {
        assert(listRes.json.data[i].price >= listRes.json.data[i - 1].price, 'Dishes not sorted ascending');
      }
      const firstDish = listRes.json.data[0];
      assert(
        typeof firstDish.id === 'string' &&
          typeof firstDish.restaurantId === 'string' &&
          typeof firstDish.name === 'string' &&
          typeof firstDish.price === 'number' &&
          typeof firstDish.isAvailable === 'boolean' &&
          typeof firstDish.isVegetarian === 'boolean' &&
          Array.isArray(firstDish.tags),
        'Dish DTO missing expected canonical fields',
      );
      assert(
        !listRes.text.includes('sourceMetadata') &&
          !listRes.text.includes('externalSourceId') &&
          !listRes.text.includes('ingestionBatchId') &&
          !listRes.text.includes('_ingestionContentDigest'),
        'Internal dish ingestion metadata leaked',
      );
      sampleDishId = firstDish.id;
      return `HTTP 200 (total=${listRes.json.meta.total}, sortedAsc=true, sanitized=true)`;
    });

    await runCheck('Flow B: Dish', '3-4. Retrieve dish detail with zero internal metadata leakage', async () => {
      const res = await httpRequest(BASE_URL, `/api/v1/dishes/${sampleDishId}`);
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(res.json?.id === sampleDishId && res.json?._id === sampleDishId, 'Dish ID mismatch');
      assert(
        !res.text.includes('sourceMetadata') &&
          !res.text.includes('externalSourceId') &&
          !res.text.includes('ingestionBatchId') &&
          !res.text.includes('_ingestionContentDigest'),
        'Internal metadata leaked in dish detail',
      );
      return `HTTP 200 (${res.json.name}, ${res.json.price} VND)`;
    });

    // =========================================================================
    // FLOW C — FOOD RECOMMENDATIONS
    // =========================================================================
    await runCheck('Flow C: Recommendations', '1-2. Hybrid AI recommendation with keyword, GPS, radius & budget', async () => {
      const res = await httpRequest(
        BASE_URL,
        '/api/v1/recommendations/food?keyword=Ph%E1%BB%9F&latitude=10.785&longitude=106.688&radiusKm=5&maxBudget=100000',
      );
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(
        res.json?.meta?.strategy === 'hybrid' || res.json?.meta?.strategy === 'deterministic',
        'Unexpected recommendation strategy',
      );
      assert(
        typeof res.json?.meta?.total === 'number' &&
          typeof res.json?.meta?.limit === 'number' &&
          res.json?.meta?.weights &&
          typeof res.json.meta.weights.aiBlendWeight === 'number',
        'Recommendation meta missing canonical fields (total, limit, strategy, weights)',
      );
      assert(res.json?.data?.length >= 1, 'Expected >= 1 recommendation');
      const rec = res.json.data[0];
      assert(
        rec.restaurant &&
          Array.isArray(rec.recommendedDishes) &&
          typeof rec.score === 'number' &&
          Array.isArray(rec.reasons),
        'Recommendation item missing canonical fields (restaurant, recommendedDishes, score, reasons)',
      );
      return `HTTP 200 (strategy=${res.json.meta.strategy}, matches=${res.json.data.length})`;
    });

    await runCheck('Flow C: Recommendations', '3. Dietary (vegetarian) + budget recommendation', async () => {
      const res = await httpRequest(
        BASE_URL,
        '/api/v1/recommendations/food?isVegetarian=true&maxBudget=60000',
      );
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(res.json?.data?.length >= 1, 'Expected vegetarian matches');
      for (const item of res.json.data) {
        assert(item.recommendedDishes.every((d) => d.isVegetarian === true && d.price <= 60000), 'Constraint violated');
      }
      return `HTTP 200 (matches=${res.json.data.length})`;
    });

    await runCheck('Flow C: Recommendations', '4. Invalid recommendation params return HTTP 400', async () => {
      for (const path of [
        '/api/v1/recommendations/food?latitude=0&longitude=0',
        '/api/v1/recommendations/food?minBudget=200000&maxBudget=50000',
        '/api/v1/recommendations/food?limit=99',
      ]) {
        const res = await httpRequest(BASE_URL, path);
        assert(res.status === 400, `Expected 400 for ${path}, got ${res.status}`);
      }
      return 'All 3 invalid queries returned HTTP 400';
    });

    // =========================================================================
    // FLOW D — AUTHENTICATED ITINERARY LIFECYCLE
    // =========================================================================
    await runCheck('Flow D: Itinerary', '1. Unauthenticated & forged-JWT requests rejected with HTTP 401', async () => {
      const noAuth = await httpRequest(BASE_URL, '/api/v1/itineraries');
      assert(noAuth.status === 401, `Expected 401, got ${noAuth.status}`);
      const badJwt = signTestJwt({ sub: '674000000000000000000001', role: 'user' }, 'wrong-test-secret');
      const forged = await httpRequest(BASE_URL, '/api/v1/itineraries', { token: badJwt });
      assert(forged.status === 401, `Expected 401 for forged JWT, got ${forged.status}`);
      return 'HTTP 401 (unauthenticated & forged JWT rejected)';
    });

    await runCheck('Flow D: Itinerary', '2. Login ephemeral User A & User B and verify /auth/profile', async () => {
      userA = await createEphemeralTestUser(BASE_URL, 'fe-a', runId);
      userB = await createEphemeralTestUser(BASE_URL, 'fe-b', runId);
      testUsers.push(userA, userB);

      const profileRes = await httpRequest(BASE_URL, '/api/v1/auth/profile', {
        token: userA.accessToken,
      });
      assert(profileRes.status === 200, `Expected 200 on /auth/profile, got ${profileRes.status}`);
      assert(String(profileRes.json?.id) === userA.id, 'Profile user ID mismatch');
      assert(
        !('password' in profileRes.json) && !('hashedRefreshToken' in profileRes.json),
        'Sensitive auth fields leaked in /auth/profile',
      );
      return `Authenticated User A (${userA.id}) & User B (${userB.id}), profile verified`;
    });

    await runCheck('Flow D: Itinerary', '3. Generate, list, and retrieve itinerary via Gateway', async () => {
      const genRes = await httpRequest(BASE_URL, '/api/v1/itineraries/generate', {
        method: 'POST',
        token: userA.accessToken,
        body: {
          prompt: 'Food tour Sài Gòn cuối tuần',
          start_time: '11:00',
          end_time: '15:00',
          lat: 10.7769,
          lng: 106.7009,
          budget: 300000,
          desired_stops: 2,
          routing_mode: 'motorbike',
        },
      });
      assert(genRes.status === 201, `Expected 201, got ${genRes.status}: ${genRes.text}`);
      assert(
        genRes.json?.user_id === userA.id &&
          genRes.json?.status === 'generated' &&
          genRes.json?.routing_mode === 'motorbike' &&
          typeof genRes.json?.total_cost === 'number',
        'Generated itinerary response missing canonical snake_case fields',
      );
      itineraryId = String(genRes.json._id || genRes.json.id);
      createdItineraries.push({ id: itineraryId, ownerToken: userA.accessToken });
      stops = genRes.json.stops;
      assert(Array.isArray(stops) && stops.length >= 2, 'Expected >= 2 stops');
      assert(
        typeof stops[0].stop_id === 'string' &&
          typeof stops[0].restaurant_id === 'string' &&
          typeof stops[0].order_index === 'number',
        'Itinerary stop missing canonical snake_case fields',
      );

      const listRes = await httpRequest(BASE_URL, '/api/v1/itineraries', {
        token: userA.accessToken,
      });
      assert(
        listRes.status === 200 &&
          Array.isArray(listRes.json) &&
          listRes.json.some((it) => String(it._id) === itineraryId),
        'Generated itinerary not returned in GET /api/v1/itineraries',
      );

      const detailRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}`, {
        token: userA.accessToken,
      });
      assert(
        detailRes.status === 200 &&
          String(detailRes.json._id) === itineraryId &&
          detailRes.json.user_id === userA.id,
        'Retrieve detail failed',
      );
      return `HTTP 201 generated -> list & detail HTTP 200 (stops=${stops.length})`;
    });

    await runCheck('Flow D: Itinerary', '4-6. Reorder (stop_ids), recalculate (routing_mode), add/remove stop (restaurant_id), & update status', async () => {
      const reversed = [...stops].reverse().map((s) => s.stop_id);
      const reorderRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}/reorder`, {
        method: 'PATCH',
        token: userA.accessToken,
        body: { stop_ids: reversed },
      });
      assert(reorderRes.status === 200, `Reorder failed: ${reorderRes.status}`);
      const reorderedIds = reorderRes.json.stops.map((s) => s.stop_id);
      assert(
        JSON.stringify(reorderedIds) === JSON.stringify(reversed),
        `Expected reordered stop_ids ${JSON.stringify(reversed)}, got ${JSON.stringify(reorderedIds)}`,
      );

      const recalcRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}/recalculate`, {
        method: 'POST',
        token: userA.accessToken,
        body: { budget: 350000, routing_mode: 'car', start_time: '12:00' },
      });
      assert(recalcRes.status === 201 || recalcRes.status === 200, `Recalculate failed: ${recalcRes.status}`);
      assert(
        recalcRes.json?.budget === 350000 &&
          recalcRes.json?.routing_mode === 'car' &&
          recalcRes.json?.start_time === '12:00',
        'Recalculate response did not persist updated budget/routing_mode/start_time',
      );

      const stopsBeforeAdd = recalcRes.json.stops.length;
      const existingIds = new Set(recalcRes.json.stops.map((s) => s.restaurant_id));
      const nextCand = localCandidates.find((r) => !existingIds.has(r.id)) || localCandidates[0];
      const addRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}/stops`, {
        method: 'POST',
        token: userA.accessToken,
        body: { restaurant_id: nextCand.id },
      });
      assert(addRes.status === 201 || addRes.status === 200, `Add stop failed: ${addRes.status}`);
      assert(
        addRes.json?.stops?.length === stopsBeforeAdd + 1,
        `Expected ${stopsBeforeAdd + 1} stops after add, got ${addRes.json?.stops?.length}`,
      );
      const addedStop = addRes.json.stops[addRes.json.stops.length - 1];
      assert(addedStop.restaurant_id === nextCand.id, 'Added stop restaurant_id mismatch');

      const remRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}/stops/${addedStop.stop_id}`, {
        method: 'DELETE',
        token: userA.accessToken,
      });
      assert(remRes.status === 200, `Remove stop failed: ${remRes.status}`);
      assert(
        remRes.json?.stops?.length === stopsBeforeAdd &&
          !remRes.json.stops.some((s) => s.stop_id === addedStop.stop_id),
        'Removed stop still present after DELETE',
      );

      const statusRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}`, {
        method: 'PATCH',
        token: userA.accessToken,
        body: { status: 'confirmed' },
      });
      assert(statusRes.status === 200, `Update status failed: ${statusRes.status}`);
      assert(
        statusRes.json?.status === 'confirmed' && statusRes.json?.confirmedBy === userA.id,
        'Itinerary status update or audit trail mismatch',
      );

      return `reorder=200, recalculate=${recalcRes.status}, add=${addRes.status}, remove=200, status=200`;
    });

    await runCheck('Flow D: Itinerary', '7. Cross-user ownership denial (403) & owner delete (200 -> 404)', async () => {
      const crossGet = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}`, {
        token: userB.accessToken,
      });
      assert(crossGet.status === 403, `Expected 403 for cross-user GET, got ${crossGet.status}`);
      const crossDel = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}`, {
        method: 'DELETE',
        token: userB.accessToken,
      });
      assert(crossDel.status === 403, `Expected 403 for cross-user DELETE, got ${crossDel.status}`);

      const delRes = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}`, {
        method: 'DELETE',
        token: userA.accessToken,
      });
      assert(delRes.status === 200, `Owner DELETE failed: ${delRes.status}`);
      const postDel = await httpRequest(BASE_URL, `/api/v1/itineraries/${itineraryId}`, {
        token: userA.accessToken,
      });
      assert(postDel.status === 404, `Expected 404 after DELETE, got ${postDel.status}`);
      return 'Cross-user=403, Owner delete=200 -> post-delete=404';
    });
  } finally {
    try {
      const cleanup = await cleanupEphemeralTestData({
        baseUrl: BASE_URL,
        createdItineraries,
        testUsers,
        checkDocker: CHECK_DOCKER,
      });
      results.push({
        flow: 'Cleanup',
        name: 'Remove ephemeral test records created by this run',
        status: 'PASS',
        durationMs: 0,
        detail: `apiDeletedItineraries=${cleanup.apiDeletedItineraries}, mongoDeletedUsers=${cleanup.mongoDeletedUsers}, mongoDeletedItineraries=${cleanup.mongoDeletedItineraries}`,
      });
    } catch (cleanupErr) {
      results.push({
        flow: 'Cleanup',
        name: 'Remove ephemeral test records created by this run',
        status: 'FAIL',
        durationMs: 0,
        detail: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
      });
    }
  }

  let passCount = 0;
  let failCount = 0;
  for (const r of results) {
    if (r.status === 'PASS') passCount += 1;
    else failCount += 1;
    console.log(`[${r.status.padEnd(4)}] (${r.durationMs}ms) ${r.flow} :: ${r.name} -> ${r.detail}`);
  }

  console.log(`\nSummary: ${passCount} PASS, ${failCount} FAIL (Total: ${results.length})\n`);
  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[FAIL] Fatal frontend integration E2E error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
