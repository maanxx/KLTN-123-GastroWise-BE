import type { Db } from 'mongodb';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import { ADMIN_PERMISSIONS } from '../rbac/admin-permissions';
import {
  DEMO_ACCOUNT_SPECS,
  DEMO_PASSWORD_ENV,
  buildDemoAccountsDataset,
  demoAccountId,
  demoAccountEmail,
  executeDemoAccountsSeeding,
  readDemoPassword,
  resolveDemoAccountsTarget,
} from './demo-accounts';

const LOCAL = {
  MONGODB_URI_CORE: 'mongodb://127.0.0.1:27130',
  MONGODB_URI_PLANNING: 'mongodb://127.0.0.1:27130',
};
// Generated per run: no password-like literal lives in the repository.
const PASSWORD = `t-${randomBytes(12).toString('hex')}`;

describe('demo accounts: target guard', () => {
  it('accepts loopback hosts with the local test databases', () => {
    const t = resolveDemoAccountsTarget(LOCAL);
    expect(t.coreDbName).toBe('gastro_core_test');
    expect(t.planningDbName).toBe('gastro_planning_test');
    expect(() =>
      resolveDemoAccountsTarget({
        MONGODB_URI_CORE: 'mongodb://root:pw@localhost:27017/admin',
        MONGODB_URI_PLANNING: 'mongodb://[::1]:27017',
      }),
    ).not.toThrow();
  });

  it.each([
    [
      'SRV / Atlas URI',
      {
        MONGODB_URI_CORE:
          'mongodb+srv://u:p@cluster01.abcd.mongodb.net/gastrowise',
      },
      /SRV\/Atlas/,
    ],
    [
      'Atlas host without SRV',
      {
        MONGODB_URI_CORE:
          'mongodb://u:p@cluster01-shard-00-00.abcd.mongodb.net:27017',
      },
      /Atlas host/,
    ],
    [
      'remote host',
      { MONGODB_URI_CORE: 'mongodb://10.0.0.5:27017' },
      /non-loopback/,
    ],
    [
      'docker service host',
      { MONGODB_URI_CORE: 'mongodb://mongo-test:27017' },
      /non-loopback/,
    ],
    [
      'replica-set host list',
      { MONGODB_URI_CORE: 'mongodb://127.0.0.1:27017,10.0.0.5:27017' },
      /non-loopback/,
    ],
    [
      'host hidden behind a credential with @',
      { MONGODB_URI_PLANNING: 'mongodb://localhost@evil.example.com:27017' },
      /non-loopback/,
    ],
  ])('refuses %s', (_label, override, error) => {
    expect(() => resolveDemoAccountsTarget({ ...LOCAL, ...override })).toThrow(
      error,
    );
  });

  it('refuses production NODE_ENV, missing URIs and any non-test database name', () => {
    expect(() =>
      resolveDemoAccountsTarget({ ...LOCAL, NODE_ENV: 'Production' }),
    ).toThrow(/NODE_ENV=production/);
    expect(() =>
      resolveDemoAccountsTarget({ MONGODB_URI_CORE: LOCAL.MONGODB_URI_CORE }),
    ).toThrow(/required/);
    for (const name of [
      'gastrowise',
      'gastro_core_staging',
      'gastro_core',
      'gastro_planning_test',
    ]) {
      expect(() =>
        resolveDemoAccountsTarget({ ...LOCAL, CORE_DB_NAME: name }),
      ).toThrow(/Refusing database/);
    }
    expect(() =>
      resolveDemoAccountsTarget({
        ...LOCAL,
        PLANNING_DB_NAME: 'gastro_core_test',
      }),
    ).toThrow(/Refusing database/);
  });
});

describe('demo accounts: password', () => {
  it('reads the password only from the environment and never echoes it', () => {
    expect(readDemoPassword({ [DEMO_PASSWORD_ENV]: PASSWORD })).toBe(PASSWORD);
    const cases = [undefined, '', 'short-pw', ` ${PASSWORD}`, `${PASSWORD}\n`];
    for (const value of cases) {
      let message = '';
      try {
        readDemoPassword({ [DEMO_PASSWORD_ENV]: value });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(DEMO_PASSWORD_ENV);
      if (value && value.trim()) expect(message).not.toContain(value.trim());
    }
  });
});

describe('demo accounts: dataset', () => {
  const ds = buildDemoAccountsDataset(
    '$2b$10$hash',
    new Date('2026-12-11T00:00:00Z'),
  );
  const byKey = (key: string) =>
    ds.users.find((u) => u.username === `demo_${key}`) as Record<
      string,
      unknown
    >;

  it('has one account per requested role/profile with canonical stored roles', () => {
    expect(byKey('super_admin').role).toBe('super_admin');
    expect(byKey('admin_none')).toMatchObject({
      role: 'admin',
      permissions: [],
    });
    expect(byKey('admin_analytics')).toMatchObject({
      role: 'admin',
      permissions: ['analytics.read'],
    });
    expect(byKey('admin_reviews')).toMatchObject({
      role: 'admin',
      permissions: ['reviews.read'],
    });
    expect(byKey('admin_full').permissions).toEqual([...ADMIN_PERMISSIONS]);
    expect(byKey('owner_a').role).toBe('owner');
    expect(byKey('owner_b').role).toBe('owner');
    expect(byKey('user_demo').role).toBe('user');
    for (const u of ds.users) {
      expect(['user', 'owner', 'admin', 'super_admin']).toContain(u.role);
      expect(u.email).toMatch(/@demo\.gastrowise\.test$/);
      expect(u.status).toBe('active');
    }
  });

  it('uses unique deterministic ids, emails and usernames', () => {
    for (const docs of [ds.users, ds.restaurants, ds.menuItems, ds.reviews]) {
      expect(new Set(docs.map((d) => String(d._id))).size).toBe(docs.length);
    }
    expect(new Set(ds.users.map((u) => u.email)).size).toBe(ds.users.length);
    expect(String(buildDemoAccountsDataset('x').users[0]._id)).toBe(
      String(ds.users[0]._id),
    );
  });

  it('gives each owner only its own restaurants, and every reference resolves', () => {
    const ownerA = String(demoAccountId('owner_a'));
    const ownerB = String(demoAccountId('owner_b'));
    const owned = (owner: string) =>
      ds.restaurants
        .filter((r) => String(r.ownerId) === owner)
        .map((r) => r.slug);
    expect(owned(ownerA)).toEqual(['demo-a1', 'demo-a2', 'demo-a3']);
    expect(owned(ownerB)).toEqual(['demo-b1', 'demo-b2']);
    const restIds = new Set(ds.restaurants.map((r) => String(r._id)));
    const userIds = new Set(ds.users.map((u) => String(u._id)));
    expect(ds.menuItems.every((m) => restIds.has(String(m.restaurantId)))).toBe(
      true,
    );
    expect(
      ds.reviews.every(
        (r) =>
          restIds.has(String(r.restaurantId)) && userIds.has(String(r.userId)),
      ),
    ).toBe(true);
    const pairs = new Set(
      ds.reviews.map((r) => `${String(r.userId)}|${String(r.restaurantId)}`),
    );
    expect(pairs.size).toBe(ds.reviews.length);
  });

  it('derives rating fields from active reviews only and fabricates no images', () => {
    const a1 = ds.restaurants.find((r) => r.slug === 'demo-a1') as Record<
      string,
      unknown
    >;
    expect(a1).toMatchObject({
      reviewsCount: 2,
      diemTrungBinh: 4.5,
      ratingSource: 'user_reviews',
    });
    const a3 = ds.restaurants.find((r) => r.slug === 'demo-a3') as Record<
      string,
      unknown
    >;
    expect(a3).toMatchObject({
      status: 'pending',
      reviewsCount: 0,
      ratingSource: 'none',
    });
    expect(a3.diemTrungBinh).toBeUndefined();
    expect(ds.restaurants.every((r) => r.avatarUrl === '')).toBe(true);
    expect(ds.menuItems.every((m) => m.image === '')).toBe(true);
    const statuses = new Set(ds.reviews.map((r) => r.status));
    expect(statuses).toEqual(new Set(['active', 'hidden', 'pending']));
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- loosely typed test double for the mongodb Db API */
/** Minimal in-memory stand-in for the mongodb Db API used by the seeder. */
function fakeDb(name: string) {
  const store = new Map<string, Map<string, Record<string, unknown>>>();
  const col = (c: string) => {
    if (!store.has(c)) store.set(c, new Map());
    return store.get(c) as Map<string, Record<string, unknown>>;
  };
  const inIds = (filter: any) => {
    const ids: unknown[] = filter?._id?.$in ?? filter?._id?.$nin;
    return ids ? new Set(ids.map(String)) : null;
  };
  const matches = (doc: Record<string, unknown>, filter: any): boolean => {
    if (filter._id?.$in) return inIds(filter)!.has(String(doc._id));
    if (filter._id?.$nin) {
      if (inIds(filter)!.has(String(doc._id))) return false;
      return (filter.$or || []).some((cond: any) =>
        Object.entries(cond).some(([k, v]: [string, any]) =>
          v.$in.includes(doc[k]),
        ),
      );
    }
    if (filter.$or) return filter.$or.some((cond: any) => matches(doc, cond));
    return Object.entries(filter).every(([k, v]: [string, any]) =>
      v.$in.map(String).includes(String(doc[k])),
    );
  };
  const db = {
    databaseName: name,
    store,
    collection: (c: string) => ({
      find: (filter: any) => ({
        toArray: async () =>
          [...col(c).values()].filter((d) => matches(d, filter)),
      }),
      countDocuments: async (filter: any) =>
        [...col(c).values()].filter((d) => matches(d, filter)).length,
      insertOne: async (doc: any) => {
        col(c).set(String(doc._id), { ...doc });
      },
      updateOne: async (filter: any, update: any) => {
        const doc = col(c).get(String(filter._id));
        if (doc) Object.assign(doc, update.$set);
      },
      bulkWrite: async (ops: any[]) => {
        let upsertedCount = 0;
        for (const op of ops) {
          const id = String(op.updateOne.filter._id);
          if (!col(c).has(id)) {
            col(c).set(id, { ...op.updateOne.update.$setOnInsert });
            upsertedCount++;
          }
        }
        return { upsertedCount };
      },
      deleteMany: async (filter: any) => {
        let deletedCount = 0;
        for (const [id, doc] of col(c)) {
          if (matches(doc, filter)) {
            col(c).delete(id);
            deletedCount++;
          }
        }
        return { deletedCount };
      },
    }),
  };
  return db;
}

/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */

describe('demo accounts: execution', () => {
  jest.setTimeout(30000);

  it('dry-run writes nothing', async () => {
    const core = fakeDb('gastro_core_test');
    const report = await executeDemoAccountsSeeding({
      coreDb: core as unknown as Db,
      planningDb: fakeDb('gastro_planning_test') as unknown as Db,
      password: PASSWORD,
      mode: 'dry-run',
    });
    expect(
      core.store.size === 0 ||
        [...core.store.values()].every((m) => m.size === 0),
    ).toBe(true);
    expect(report.accounts.every((a) => a.action === 'create')).toBe(true);
  });

  it('apply is idempotent, restores role/permissions, rotates a stale password, never reports secrets', async () => {
    const core = fakeDb('gastro_core_test');
    const planning = fakeDb('gastro_planning_test');
    const run = (password = PASSWORD, reset = false) =>
      executeDemoAccountsSeeding({
        coreDb: core as unknown as Db,
        planningDb: planning as unknown as Db,
        password,
        mode: 'apply',
        reset,
      });

    const first = await run();
    expect(first.accounts).toHaveLength(DEMO_ACCOUNT_SPECS.length);
    expect(first.data.restaurants.written).toBe(5);
    const users = core.store.get('users')!;
    const stored = users.get(String(demoAccountId('admin_reviews')))!;
    expect(stored.password).not.toBe(PASSWORD);
    expect(await bcrypt.compare(PASSWORD, stored.password as string)).toBe(
      true,
    );

    const second = await run();
    expect(
      second.accounts.every(
        (a) => a.action === 'unchanged' && a.passwordAction === 'keep',
      ),
    ).toBe(true);
    expect(second.data.reviews.written).toBe(0);
    expect(users.size).toBe(DEMO_ACCOUNT_SPECS.length);

    stored.permissions = ['reviews.read', 'users.manage'];
    stored.role = 'super_admin';
    const third = await run('another-local-pass-2');
    const admin = third.accounts.find((a) => a.key === 'admin_reviews')!;
    expect(admin).toMatchObject({ action: 'update', passwordAction: 'rotate' });
    expect(stored).toMatchObject({
      role: 'admin',
      permissions: ['reviews.read'],
      hashedRefreshToken: null,
    });

    const serialized = JSON.stringify([first, second, third]);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain('$2b$');
  });

  it('refuses to take over a non-demo account that already uses a demo email', async () => {
    const core = fakeDb('gastro_core_test');
    await core.collection('users').insertOne({
      _id: 'someone-else',
      email: demoAccountEmail('owner_a'),
      username: 'real_person',
    });
    await expect(
      executeDemoAccountsSeeding({
        coreDb: core as unknown as Db,
        planningDb: fakeDb('p') as unknown as Db,
        password: PASSWORD,
        mode: 'apply',
      }),
    ).rejects.toThrow(/non-demo user/);
  });

  it('reset removes only demo-owned documents', async () => {
    const core = fakeDb('gastro_core_test');
    const planning = fakeDb('gastro_planning_test');
    const args = {
      coreDb: core as unknown as Db,
      planningDb: planning as unknown as Db,
      password: PASSWORD,
      mode: 'apply' as const,
    };
    await executeDemoAccountsSeeding(args);
    await core
      .collection('restaurants')
      .insertOne({ _id: 'real-restaurant', tenQuan: 'Real' });
    await core.collection('reviews').insertOne({
      _id: 'real-review',
      restaurantId: 'real-restaurant',
      userId: 'real-user',
    });
    const review = core.store.get('reviews')!.values().next().value as Record<
      string,
      unknown
    >;
    review.isFeatured = true;

    const report = await executeDemoAccountsSeeding({ ...args, reset: true });
    expect(report.removedOnReset.restaurants).toBe(5);
    expect(core.store.get('restaurants')!.has('real-restaurant')).toBe(true);
    expect(core.store.get('reviews')!.has('real-review')).toBe(true);
    expect(core.store.get('reviews')!.get(String(review._id))!.isFeatured).toBe(
      false,
    );
  });
});
