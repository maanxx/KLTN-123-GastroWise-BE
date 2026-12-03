import {
  buildDemoSeedDataset,
  DEMO_EXTERNAL_SOURCE,
  DEMO_SEED_BATCH_ID,
  deterministicObjectId,
  executeDemoSeeding,
  verifyDemoSeedIntegrity,
} from './demo-seeder';

describe('M10.3 Complete Demo Database Seeder', () => {
  it('generates expected demo volume with valid Vietnamese records and strict isDemo markers', () => {
    const ds = buildDemoSeedDataset(new Date('2026-12-03T00:00:00.000Z'));

    expect(ds.batchId).toBe(DEMO_SEED_BATCH_ID);
    expect(ds.restaurants).toHaveLength(30);
    expect(ds.menuItems).toHaveLength(120);
    expect(ds.users).toHaveLength(12);
    expect(ds.reviews).toHaveLength(120);
    expect(ds.favoriteCollections).toHaveLength(24);
    expect(ds.tasteDnaProfiles).toHaveLength(12);
    expect(ds.userInteractions).toHaveLength(60);
    expect(ds.itineraries).toHaveLength(12);

    expect(
      ds.restaurants.every(
        (r) =>
          r.isDemo === true &&
          r.isVerified === false &&
          r.externalSource === DEMO_EXTERNAL_SOURCE &&
          r.status === 'open',
      ),
    ).toBe(true);
    expect(
      ds.reviews.every(
        (rev) =>
          rev.isDemo === true &&
          Array.isArray(rev.hashtags) &&
          rev.hashtags.includes('#demo') &&
          typeof rev.userName === 'string' &&
          rev.userName.endsWith('(Demo)'),
      ),
    ).toBe(true);
    expect(ds.users.every((u) => u.isDemo === true)).toBe(true);
  });

  it('passes all cross-collection relationship integrity and unique pair checks', () => {
    const ds = buildDemoSeedDataset(new Date('2026-12-03T00:00:00.000Z'));
    const integrity = verifyDemoSeedIntegrity(ds);

    expect(integrity).toEqual({
      allMenuItemsValidRestaurant: true,
      allReviewsValidRestaurantAndUser: true,
      allFavoritesValidUserAndRestaurants: true,
      allTasteDnaValidUser: true,
      allInteractionsValidUser: true,
      allItinerariesValidUserAndStops: true,
      uniqueUserRestaurantReviewPairs: true,
    });
  });

  it('produces deterministic ObjectIds across repeated runs', () => {
    const id1 = deterministicObjectId('restaurant', 'demo-rest-001');
    const id2 = deterministicObjectId('restaurant', 'demo-rest-001');
    expect(String(id1)).toBe(String(id2));
  });

  it('is idempotent and performs zero writes in dry-run mode', async () => {
    let bulkWriteCalls = 0;
    const makeFakeDb = () =>
      ({
        collection: () => ({
          countDocuments: () => Promise.resolve(0),
          find: () => ({
            toArray: () => Promise.resolve([]),
          }),
          bulkWrite: () => {
            bulkWriteCalls++;
            return Promise.resolve({ upsertedCount: 0 });
          },
        }),
      }) as unknown as Parameters<typeof executeDemoSeeding>[0]['coreDb'];

    const report = await executeDemoSeeding({
      coreDb: makeFakeDb(),
      planningDb: makeFakeDb(),
      coreDbName: 'gastro_core_test',
      planningDbName: 'gastro_planning_test',
      mode: 'dry-run',
    });

    expect(bulkWriteCalls).toBe(0);
    expect(report.mode).toBe('dry-run');
    expect(report.databasePreservation.status).toBe('not_verified');
    expect(
      report.collections.reduce((acc, c) => acc + c.plannedInserts, 0),
    ).toBe(30 + 120 + 12 + 120 + 24 + 12 + 60 + 12);
  });
});
