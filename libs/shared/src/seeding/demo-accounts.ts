import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import * as bcrypt from 'bcrypt';
import { ADMIN_PERMISSIONS } from '../rbac/admin-permissions';
import { deterministicObjectId } from './demo-seeder';

/**
 * Local demo accounts (one per role / permission profile) plus a small owned
 * dataset, for manual and E2E testing on an isolated local database only.
 *
 * - The password is never stored in code: it comes from GASTROWISE_DEMO_PASSWORD.
 * - Every document has a deterministic _id, so re-running never duplicates.
 * - Accounts are written straight into the local database (the only way to get
 *   a super_admin without public registration); the target guard refuses
 *   anything that is not a local test database.
 */

export const DEMO_ACCOUNTS_BATCH_ID = 'local-demo-accounts-v1' as const;
export const DEMO_ACCOUNTS_SOURCE = 'gastrowise_demo_accounts' as const;
export const DEMO_ACCOUNT_EMAIL_DOMAIN = 'demo.gastrowise.test' as const;
export const DEMO_PASSWORD_ENV = 'GASTROWISE_DEMO_PASSWORD' as const;
export const MIN_DEMO_PASSWORD_LENGTH = 12;

export const LOCAL_DEMO_CORE_DB = 'gastro_core_test' as const;
export const LOCAL_DEMO_PLANNING_DB = 'gastro_planning_test' as const;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export type DemoAccountKey =
  | 'super_admin'
  | 'admin_none'
  | 'admin_analytics'
  | 'admin_reviews'
  | 'admin_full'
  | 'owner_a'
  | 'owner_b'
  | 'user_demo'
  | 'reviewer_1'
  | 'reviewer_2'
  | 'reviewer_3';

export interface DemoAccountSpec {
  key: DemoAccountKey;
  role: 'super_admin' | 'admin' | 'owner' | 'user';
  permissions: readonly string[];
  firstName: string;
  lastName: string;
  purpose: string;
}

export const DEMO_ACCOUNT_SPECS: readonly DemoAccountSpec[] = [
  {
    key: 'super_admin',
    role: 'super_admin',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Super Admin',
    purpose: 'All permissions (implicit); manages admins and permissions',
  },
  {
    key: 'admin_none',
    role: 'admin',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Admin None',
    purpose: 'Admin without any business permission',
  },
  {
    key: 'admin_analytics',
    role: 'admin',
    permissions: ['analytics.read'],
    firstName: 'Demo',
    lastName: 'Admin Analytics',
    purpose: 'Aggregated statistics only',
  },
  {
    key: 'admin_reviews',
    role: 'admin',
    permissions: ['reviews.read'],
    firstName: 'Demo',
    lastName: 'Admin Reviews',
    purpose: 'Review lists, read only',
  },
  {
    key: 'admin_full',
    role: 'admin',
    permissions: [...ADMIN_PERMISSIONS],
    firstName: 'Demo',
    lastName: 'Admin Full',
    purpose: 'Every grantable admin permission',
  },
  {
    key: 'owner_a',
    role: 'owner',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Owner A',
    purpose: 'Owns restaurants A1, A2, A3',
  },
  {
    key: 'owner_b',
    role: 'owner',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Owner B',
    purpose: 'Owns restaurants B1, B2',
  },
  {
    key: 'user_demo',
    role: 'user',
    permissions: [],
    firstName: 'Demo',
    lastName: 'User',
    purpose: 'Regular customer',
  },
  {
    key: 'reviewer_1',
    role: 'user',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Reviewer 1',
    purpose: 'Review author for owner data',
  },
  {
    key: 'reviewer_2',
    role: 'user',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Reviewer 2',
    purpose: 'Review author for owner data',
  },
  {
    key: 'reviewer_3',
    role: 'user',
    permissions: [],
    firstName: 'Demo',
    lastName: 'Reviewer 3',
    purpose: 'Review author for owner data',
  },
];

export function demoAccountEmail(key: DemoAccountKey): string {
  return `${key.replace(/_/g, '-')}@${DEMO_ACCOUNT_EMAIL_DOMAIN}`;
}

export function demoAccountUsername(key: DemoAccountKey): string {
  return `demo_${key}`;
}

export function demoAccountId(key: DemoAccountKey): ObjectId {
  return deterministicObjectId('demo_account', key);
}

/** Validates the password without ever echoing it. */
export function readDemoPassword(
  envVars: Record<string, string | undefined>,
): string {
  const raw = envVars[DEMO_PASSWORD_ENV];
  if (raw === undefined || raw === '') {
    throw new Error(`${DEMO_PASSWORD_ENV} is not set.`);
  }
  if (raw !== raw.trim()) {
    throw new Error(
      `${DEMO_PASSWORD_ENV} must not start or end with whitespace.`,
    );
  }
  if (raw.length < MIN_DEMO_PASSWORD_LENGTH) {
    throw new Error(
      `${DEMO_PASSWORD_ENV} must be at least ${MIN_DEMO_PASSWORD_LENGTH} characters.`,
    );
  }
  return raw;
}

function hostOf(uri: string): string {
  const afterScheme = uri.includes('://') ? uri.split('://', 2)[1] : uri;
  const authority = afterScheme.split('/')[0];
  const hosts = authority.includes('@')
    ? authority.split('@').pop() || ''
    : authority;
  if (hosts.includes(',')) return '';
  const host = hosts.startsWith('[')
    ? hosts.slice(0, hosts.indexOf(']') + 1)
    : hosts.split(':')[0];
  return host.trim().toLowerCase();
}

export interface DemoAccountsTarget {
  coreUri: string;
  planningUri: string;
  coreDbName: typeof LOCAL_DEMO_CORE_DB;
  planningDbName: typeof LOCAL_DEMO_PLANNING_DB;
}

/**
 * Local-only target. There is intentionally no Atlas/staging/production mode:
 * refuses production NODE_ENV, SRV/Atlas URIs, replica-set host lists,
 * non-loopback hosts and any database other than the local test databases.
 */
export function resolveDemoAccountsTarget(
  envVars: Record<string, string | undefined>,
): DemoAccountsTarget {
  if ((envVars.NODE_ENV || '').trim().toLowerCase() === 'production') {
    throw new Error('Refusing to seed demo accounts with NODE_ENV=production.');
  }
  const coreUri = (envVars.MONGODB_URI_CORE || '').trim();
  const planningUri = (envVars.MONGODB_URI_PLANNING || '').trim();
  if (!coreUri || !planningUri) {
    throw new Error('MONGODB_URI_CORE and MONGODB_URI_PLANNING are required.');
  }
  for (const uri of [coreUri, planningUri]) {
    if (!uri.startsWith('mongodb://')) {
      throw new Error(
        'Refusing non mongodb:// URI (SRV/Atlas is not allowed).',
      );
    }
    if (/mongodb\.net/i.test(uri)) {
      throw new Error('Refusing Atlas host.');
    }
    const host = hostOf(uri);
    if (!LOCAL_HOSTS.has(host)) {
      throw new Error(
        `Refusing non-loopback host "${host || 'multiple hosts'}". Demo accounts are local only.`,
      );
    }
  }
  const coreDbName = (envVars.CORE_DB_NAME || LOCAL_DEMO_CORE_DB).trim();
  const planningDbName = (
    envVars.PLANNING_DB_NAME || LOCAL_DEMO_PLANNING_DB
  ).trim();
  if (
    coreDbName !== LOCAL_DEMO_CORE_DB ||
    planningDbName !== LOCAL_DEMO_PLANNING_DB
  ) {
    throw new Error(
      `Refusing database "${coreDbName}"/"${planningDbName}". Only ${LOCAL_DEMO_CORE_DB} and ${LOCAL_DEMO_PLANNING_DB} are allowed.`,
    );
  }
  return {
    coreUri,
    planningUri,
    coreDbName: LOCAL_DEMO_CORE_DB,
    planningDbName: LOCAL_DEMO_PLANNING_DB,
  };
}

type RestaurantKey = 'A1' | 'A2' | 'A3' | 'B1' | 'B2';

interface RestaurantTemplate {
  key: RestaurantKey;
  owner: 'owner_a' | 'owner_b';
  name: string;
  street: string;
  district: string;
  lat: number;
  lon: number;
  tags: string;
  hours: string;
  minPrice: number;
  maxPrice: number;
  status: 'open' | 'pending';
  dishes: Array<{ name: string; price: number; veg: boolean; cal: number }>;
}

const RESTAURANT_TEMPLATES: readonly RestaurantTemplate[] = [
  {
    key: 'A1',
    owner: 'owner_a',
    name: 'Demo A1 · Cơm Tấm Phố Cũ',
    street: '12 Nguyễn Trãi',
    district: 'Quận 1',
    lat: 10.7699,
    lon: 106.6893,
    tags: 'Cơm tấm, Món Việt',
    hours: '06:00 - 21:00',
    minPrice: 35000,
    maxPrice: 70000,
    status: 'open',
    dishes: [
      { name: 'Cơm tấm sườn bì chả', price: 55000, veg: false, cal: 720 },
      { name: 'Cơm tấm sườn non', price: 65000, veg: false, cal: 680 },
      { name: 'Canh rong biển', price: 15000, veg: true, cal: 60 },
    ],
  },
  {
    key: 'A2',
    owner: 'owner_a',
    name: 'Demo A2 · Bún Chả Hà Thành',
    street: '45 Lê Thánh Tôn',
    district: 'Quận 1',
    lat: 10.7765,
    lon: 106.7019,
    tags: 'Bún chả, Món Bắc',
    hours: '10:00 - 21:30',
    minPrice: 45000,
    maxPrice: 80000,
    status: 'open',
    dishes: [
      { name: 'Bún chả đặc biệt', price: 65000, veg: false, cal: 610 },
      { name: 'Nem rán', price: 40000, veg: false, cal: 420 },
      { name: 'Trà đá chanh', price: 10000, veg: true, cal: 40 },
    ],
  },
  {
    key: 'A3',
    owner: 'owner_a',
    name: 'Demo A3 · Quán Mới Chờ Duyệt',
    street: '8 Võ Văn Tần',
    district: 'Quận 3',
    lat: 10.7752,
    lon: 106.6907,
    tags: 'Ăn vặt',
    hours: '15:00 - 22:00',
    minPrice: 20000,
    maxPrice: 50000,
    status: 'pending',
    dishes: [{ name: 'Bánh tráng trộn', price: 25000, veg: true, cal: 330 }],
  },
  {
    key: 'B1',
    owner: 'owner_b',
    name: 'Demo B1 · Phở Bò Gia Truyền',
    street: '102 Pasteur',
    district: 'Quận 3',
    lat: 10.7801,
    lon: 106.6935,
    tags: 'Phở, Món Việt',
    hours: '05:30 - 22:00',
    minPrice: 50000,
    maxPrice: 90000,
    status: 'open',
    dishes: [
      { name: 'Phở bò tái nạm', price: 65000, veg: false, cal: 550 },
      { name: 'Phở bò đặc biệt', price: 85000, veg: false, cal: 690 },
      { name: 'Quẩy', price: 10000, veg: true, cal: 180 },
    ],
  },
  {
    key: 'B2',
    owner: 'owner_b',
    name: 'Demo B2 · Chè Ba Miền',
    street: '30 Trần Quang Khải',
    district: 'Quận 1',
    lat: 10.7915,
    lon: 106.6898,
    tags: 'Chè, Tráng miệng',
    hours: '13:00 - 23:00',
    minPrice: 20000,
    maxPrice: 45000,
    status: 'open',
    dishes: [
      { name: 'Chè khúc bạch', price: 35000, veg: true, cal: 290 },
      { name: 'Chè thái sầu riêng', price: 40000, veg: true, cal: 410 },
    ],
  },
];

interface ReviewTemplate {
  restaurant: RestaurantKey;
  author: DemoAccountKey;
  rating: number;
  status: 'active' | 'hidden' | 'pending';
  text: string;
}

/** Owner data: active, hidden and pending reviews; A3 has none (empty state). */
const REVIEW_TEMPLATES: readonly ReviewTemplate[] = [
  {
    restaurant: 'A1',
    author: 'user_demo',
    rating: 5,
    status: 'active',
    text: 'Sườn nướng thơm, cơm dẻo, phục vụ nhanh.',
  },
  {
    restaurant: 'A1',
    author: 'reviewer_1',
    rating: 4,
    status: 'active',
    text: 'Ngon, giá hợp lý, hơi đông vào buổi trưa.',
  },
  {
    restaurant: 'A1',
    author: 'reviewer_2',
    rating: 2,
    status: 'hidden',
    text: 'Nội dung bị ẩn để kiểm thử: chờ kiểm duyệt.',
  },
  {
    restaurant: 'A1',
    author: 'reviewer_3',
    rating: 3,
    status: 'pending',
    text: 'Tạm được, chả hơi khô.',
  },
  {
    restaurant: 'A2',
    author: 'user_demo',
    rating: 4,
    status: 'active',
    text: 'Bún chả đúng vị Hà Nội, nước chấm vừa.',
  },
  {
    restaurant: 'A2',
    author: 'reviewer_1',
    rating: 1,
    status: 'active',
    text: 'Chờ món quá lâu, thịt nguội.',
  },
  {
    restaurant: 'B1',
    author: 'user_demo',
    rating: 5,
    status: 'active',
    text: 'Nước dùng trong, ngọt xương, thịt mềm.',
  },
  {
    restaurant: 'B1',
    author: 'reviewer_2',
    rating: 4,
    status: 'active',
    text: 'Phở ngon, bãi xe hơi chật.',
  },
  {
    restaurant: 'B1',
    author: 'reviewer_3',
    rating: 1,
    status: 'hidden',
    text: 'Nội dung bị ẩn để kiểm thử: ngôn từ không phù hợp.',
  },
  {
    restaurant: 'B2',
    author: 'reviewer_1',
    rating: 4,
    status: 'active',
    text: 'Chè mát, không quá ngọt.',
  },
];

/** Saved restaurants per account: gives /favorites/top real counts (A1 3, B1 2, A2 1). */
const SAVED_RESTAURANTS: Partial<Record<DemoAccountKey, RestaurantKey[]>> = {
  user_demo: ['A1', 'B1'],
  reviewer_1: ['A1'],
  reviewer_2: ['A1', 'A2'],
  reviewer_3: ['B1'],
};

export function demoRestaurantId(key: RestaurantKey): ObjectId {
  return deterministicObjectId('demo_account_restaurant', key);
}

export interface DemoAccountsDataset {
  users: Array<Record<string, unknown>>;
  restaurants: Array<Record<string, unknown>>;
  menuItems: Array<Record<string, unknown>>;
  reviews: Array<Record<string, unknown>>;
}

export function buildDemoAccountsDataset(
  passwordHash: string,
  now: Date = new Date(),
): DemoAccountsDataset {
  const users = DEMO_ACCOUNT_SPECS.map((spec) => ({
    _id: demoAccountId(spec.key),
    username: demoAccountUsername(spec.key),
    email: demoAccountEmail(spec.key),
    password: passwordHash,
    firstName: spec.firstName,
    lastName: spec.lastName,
    role: spec.role,
    permissions: [...spec.permissions],
    preferences: [],
    savedRestaurants: (SAVED_RESTAURANTS[spec.key] || []).map(demoRestaurantId),
    status: 'active',
    hashedRefreshToken: null,
    isDemo: true,
    demoBatchId: DEMO_ACCOUNTS_BATCH_ID,
    createdAt: now,
    updatedAt: now,
  }));

  const restaurants = RESTAURANT_TEMPLATES.map((tpl) => {
    // Rating fields are derived from the seeded active reviews only.
    const active = REVIEW_TEMPLATES.filter(
      (r) => r.restaurant === tpl.key && r.status === 'active',
    );
    const avg = active.length
      ? Math.round(
          (active.reduce((sum, r) => sum + r.rating, 0) / active.length) * 10,
        ) / 10
      : null;
    return {
      _id: demoRestaurantId(tpl.key),
      externalSource: DEMO_ACCOUNTS_SOURCE,
      externalSourceId: `demo-account-rest-${tpl.key}`,
      isDemo: true,
      ingestionBatchId: DEMO_ACCOUNTS_BATCH_ID,
      tenQuan: tpl.name,
      cityId: 'hcmc',
      diaChi: `${tpl.street}, ${tpl.district}, TP. HCM`,
      gioMoCua: tpl.hours,
      giaCa: `${tpl.minPrice.toLocaleString('vi-VN')}đ - ${tpl.maxPrice.toLocaleString('vi-VN')}đ`,
      tags: tpl.tags,
      lat: tpl.lat,
      lon: tpl.lon,
      location: { type: 'Point', coordinates: [tpl.lon, tpl.lat] },
      ownerId: demoAccountId(tpl.owner),
      status: tpl.status,
      requiresManualReview: tpl.status === 'pending',
      isVerified: false,
      isFeatured: false,
      avatarUrl: '',
      slug: `demo-${tpl.key.toLowerCase()}`,
      description: `Nhà hàng demo của ${tpl.owner === 'owner_a' ? 'Owner A' : 'Owner B'} (dữ liệu kiểm thử local).`,
      reviewsCount: active.length,
      ...(avg === null
        ? { ratingSource: 'none' }
        : {
            diemTrungBinh: avg,
            rating: avg,
            rawRating: avg,
            ratingScale: '5_point',
            _ratingNormalized: true,
            ratingSource: 'user_reviews',
          }),
      createdAt: now,
      updatedAt: now,
    };
  });

  const menuItems = RESTAURANT_TEMPLATES.flatMap((tpl) =>
    tpl.dishes.map((dish, idx) => ({
      _id: deterministicObjectId('demo_account_dish', `${tpl.key}-${idx + 1}`),
      restaurantId: demoRestaurantId(tpl.key),
      name: dish.name,
      description: `${dish.name} (món demo của ${tpl.name}).`,
      price: dish.price,
      image: '',
      isVegetarian: dish.veg,
      calories: dish.cal,
      tags: tpl.tags.split(',').map((t) => t.trim()),
      isAvailable: true,
      isFeatured: idx === 0,
      externalSource: DEMO_ACCOUNTS_SOURCE,
      externalSourceId: `demo-account-dish-${tpl.key}-${idx + 1}`,
      ingestionBatchId: DEMO_ACCOUNTS_BATCH_ID,
      isDemo: true,
      createdAt: now,
      updatedAt: now,
    })),
  );

  const reviews = REVIEW_TEMPLATES.map((tpl, idx) => {
    const restaurant = RESTAURANT_TEMPLATES.find(
      (r) => r.key === tpl.restaurant,
    ) as RestaurantTemplate;
    const author = DEMO_ACCOUNT_SPECS.find(
      (a) => a.key === tpl.author,
    ) as DemoAccountSpec;
    // Spread creation times so "latest first" ordering is observable.
    const createdAt = new Date(now.getTime() - (idx + 1) * 3600 * 1000);
    return {
      _id: deterministicObjectId(
        'demo_account_review',
        `${tpl.restaurant}-${tpl.author}`,
      ),
      restaurantId: demoRestaurantId(tpl.restaurant),
      tenQuan: restaurant.name,
      userId: demoAccountId(tpl.author),
      userName: `${author.firstName} ${author.lastName}`,
      diemReview: tpl.rating,
      noiDung: tpl.text,
      hashtags: [],
      images: [],
      likes: 0,
      status: tpl.status,
      isFeatured: false,
      pinnedAt: null,
      isDemo: true,
      demoBatchId: DEMO_ACCOUNTS_BATCH_ID,
      createdAt,
      updatedAt: createdAt,
    };
  });

  return { users, restaurants, menuItems, reviews };
}

export interface DemoAccountsReport {
  mode: 'dry-run' | 'apply';
  reset: boolean;
  coreDbName: string;
  planningDbName: string;
  accounts: Array<{
    key: DemoAccountKey;
    email: string;
    role: string;
    permissions: number;
    action: 'create' | 'update' | 'unchanged';
    passwordAction: 'set' | 'rotate' | 'keep';
  }>;
  data: Record<string, { planned: number; existing: number; written: number }>;
  removedOnReset: Record<string, number>;
}

function sameStrings(a: unknown, b: readonly string[]): boolean {
  return (
    Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i])
  );
}

/**
 * Seeds the accounts and owned data. Dry-run reads only.
 * Users: role/permissions/status are always restored to the spec; the password
 * hash is replaced only when it no longer matches GASTROWISE_DEMO_PASSWORD.
 * Data: inserted when missing; existing documents are kept unless `reset`.
 * `reset` deletes only demo-owned documents (fixed _ids, demo restaurants'
 * reviews/menu, and data created by demo accounts) before seeding again.
 */
export async function executeDemoAccountsSeeding(params: {
  coreDb: Db;
  planningDb: Db;
  password: string;
  mode: 'dry-run' | 'apply';
  reset?: boolean;
  now?: Date;
}): Promise<DemoAccountsReport> {
  const { coreDb, planningDb, password, mode } = params;
  const reset = Boolean(params.reset);
  const apply = mode === 'apply';
  const passwordHash = await bcrypt.hash(password, 10);
  const dataset = buildDemoAccountsDataset(passwordHash, params.now);
  const usersCol = coreDb.collection<Record<string, unknown>>('users');

  const userIds = dataset.users.map((u) => u._id as ObjectId);
  const restaurantIds = dataset.restaurants.map((r) => r._id as ObjectId);

  // Refuse to take over an account that is not ours (same email/username, other _id).
  const conflicts = await usersCol
    .find(
      {
        _id: { $nin: userIds },
        $or: [
          { email: { $in: dataset.users.map((u) => u.email as string) } },
          { username: { $in: dataset.users.map((u) => u.username as string) } },
        ],
      },
      { projection: { email: 1, username: 1 } },
    )
    .toArray();
  if (conflicts.length > 0) {
    throw new Error(
      `Refusing: ${conflicts.length} non-demo user(s) already use a demo email/username. Remove them manually first.`,
    );
  }

  const removedOnReset: Record<string, number> = {};
  if (reset && apply) {
    const userIdStrings = userIds.map(String);
    const deletions: Array<[string, Db, Record<string, unknown>]> = [
      [
        'reviews',
        coreDb,
        {
          $or: [
            { restaurantId: { $in: restaurantIds } },
            { userId: { $in: userIds } },
          ],
        },
      ],
      ['menu_items', coreDb, { restaurantId: { $in: restaurantIds } }],
      ['restaurants', coreDb, { _id: { $in: restaurantIds } }],
      ['favoritecollections', coreDb, { userId: { $in: userIds } }],
      [
        'user_interactions',
        coreDb,
        { userId: { $in: [...userIds, ...userIdStrings] } },
      ],
      [
        'taste_dna_profiles',
        coreDb,
        { userId: { $in: [...userIds, ...userIdStrings] } },
      ],
      ['users', coreDb, { _id: { $in: userIds } }],
      [
        'itineraries',
        planningDb,
        { user_id: { $in: [...userIdStrings, ...userIds] } },
      ],
    ];
    for (const [name, db, filter] of deletions) {
      const res = await db.collection(name).deleteMany(filter);
      removedOnReset[name] = res.deletedCount;
    }
  }

  const existingUsers = await usersCol
    .find({ _id: { $in: userIds } })
    .toArray();
  const existingById = new Map(existingUsers.map((u) => [String(u._id), u]));

  const accounts: DemoAccountsReport['accounts'] = [];
  for (const spec of DEMO_ACCOUNT_SPECS) {
    const doc = dataset.users.find(
      (u) => String(u._id) === String(demoAccountId(spec.key)),
    ) as Record<string, unknown>;
    const existing = existingById.get(String(doc._id));
    let action: 'create' | 'update' | 'unchanged' = 'create';
    let passwordAction: 'set' | 'rotate' | 'keep' = 'set';
    const set: Record<string, unknown> = {};
    if (existing) {
      if (existing.role !== spec.role) set.role = spec.role;
      if (!sameStrings(existing.permissions, spec.permissions)) {
        set.permissions = [...spec.permissions];
      }
      if (existing.status !== 'active') set.status = 'active';
      const matches =
        typeof existing.password === 'string' &&
        (await bcrypt.compare(password, existing.password));
      passwordAction = matches ? 'keep' : 'rotate';
      if (!matches) {
        set.password = passwordHash;
        set.hashedRefreshToken = null;
      }
      action = Object.keys(set).length > 0 ? 'update' : 'unchanged';
    }
    if (apply) {
      if (!existing) {
        await usersCol.insertOne(doc);
      } else if (action === 'update') {
        await usersCol.updateOne(
          { _id: doc._id as ObjectId },
          { $set: { ...set, updatedAt: new Date() } },
        );
      }
    }
    accounts.push({
      key: spec.key,
      email: doc.email as string,
      role: spec.role,
      permissions: spec.permissions.length,
      action,
      passwordAction,
    });
  }

  const data: DemoAccountsReport['data'] = {};
  const collections: Array<[string, Array<Record<string, unknown>>]> = [
    ['restaurants', dataset.restaurants],
    ['menu_items', dataset.menuItems],
    ['reviews', dataset.reviews],
  ];
  for (const [name, docs] of collections) {
    const col = coreDb.collection<Record<string, unknown>>(name);
    const ids = docs.map((d) => d._id as ObjectId);
    const existing = await col.countDocuments({ _id: { $in: ids } });
    let written = 0;
    if (apply) {
      const res = await col.bulkWrite(
        docs.map((doc) => ({
          updateOne: {
            filter: { _id: doc._id as ObjectId },
            update: { $setOnInsert: doc },
            upsert: true,
          },
        })),
        { ordered: true },
      );
      written = res.upsertedCount;
    }
    data[name] = { planned: docs.length, existing, written };
  }

  return {
    mode,
    reset,
    coreDbName: coreDb.databaseName,
    planningDbName: planningDb.databaseName,
    accounts,
    data,
    removedOnReset,
  };
}
