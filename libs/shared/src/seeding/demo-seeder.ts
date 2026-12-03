import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import * as bcrypt from 'bcrypt';

export const DEMO_SEED_BATCH_ID = 'm10-3-demo-seed-20261203' as const;
export const DEMO_EXTERNAL_SOURCE = 'gastrowise_demo' as const;

export function deterministicObjectId(
  namespace: string,
  key: string,
): ObjectId {
  const hex = createHash('sha256')
    .update(`${namespace}:${key}`)
    .digest('hex')
    .slice(0, 24);
  return new ObjectId(hex);
}

export interface DemoSeedDataset {
  batchId: string;
  restaurants: Array<Record<string, unknown>>;
  menuItems: Array<Record<string, unknown>>;
  users: Array<Record<string, unknown>>;
  reviews: Array<Record<string, unknown>>;
  favoriteCollections: Array<Record<string, unknown>>;
  tasteDnaProfiles: Array<Record<string, unknown>>;
  userInteractions: Array<Record<string, unknown>>;
  itineraries: Array<Record<string, unknown>>;
}

export interface CollectionSeedPlanResult {
  database: string;
  collection: string;
  existingTotal: number;
  existingDemoCount: number;
  targetDemoCount: number;
  plannedInserts: number;
  skippedExisting: number;
  insertedCount: number;
}

export interface DatabasePreservationStatus {
  status: 'not_verified' | 'verified_unchanged' | 'mismatch';
  note: string;
  nonDemoRestaurantsBefore?: number;
  nonDemoRestaurantsAfter?: number;
  nonDemoItinerariesBefore?: number;
  nonDemoItinerariesAfter?: number;
}

export interface DemoSeedExecutionReport {
  mode: 'dry-run' | 'apply';
  batchId: string;
  coreDbName: string;
  planningDbName: string;
  collections: CollectionSeedPlanResult[];
  integrityChecks: {
    allMenuItemsValidRestaurant: boolean;
    allReviewsValidRestaurantAndUser: boolean;
    allFavoritesValidUserAndRestaurants: boolean;
    allTasteDnaValidUser: boolean;
    allInteractionsValidUser: boolean;
    allItinerariesValidUserAndStops: boolean;
    uniqueUserRestaurantReviewPairs: boolean;
  };
  databasePreservation: DatabasePreservationStatus;
}

const DEMO_RESTAURANT_TEMPLATES = [
  {
    name: 'Quán Phở Bò Gia Truyền (Demo) - Nguyễn Đình Chiểu',
    district: 'Quận 3',
    street: '110 Nguyễn Đình Chiểu',
    lat: 10.7819,
    lon: 106.6952,
    tags: 'Món Việt, Phở, Ăn Sáng',
    minPrice: 55000,
    maxPrice: 85000,
    hours: '06:30 - 21:30',
  },
  {
    name: 'Bếp Cơm Tấm Sài Gòn (Demo) - Lê Văn Sỹ',
    district: 'Quận Phú Nhuận',
    street: '245 Lê Văn Sỹ',
    lat: 10.7931,
    lon: 106.6712,
    tags: 'Món Việt, Cơm Tấm, Ăn Trưa',
    minPrice: 45000,
    maxPrice: 75000,
    hours: '07:00 - 22:00',
  },
  {
    name: 'Bún Bò Cố Đô (Demo) - Hai Bà Trưng',
    district: 'Quận 1',
    street: '188 Hai Bà Trưng',
    lat: 10.7852,
    lon: 106.6974,
    tags: 'Món Việt, Bún Bò, Món Huế',
    minPrice: 50000,
    maxPrice: 80000,
    hours: '06:30 - 22:00',
  },
  {
    name: 'Bánh Xèo Miền Tây (Demo) - Đinh Công Tráng',
    district: 'Quận 1',
    street: '46A Đinh Công Tráng',
    lat: 10.7897,
    lon: 106.6901,
    tags: 'Món Việt, Bánh Xèo, Ăn Vặt',
    minPrice: 60000,
    maxPrice: 120000,
    hours: '10:00 - 21:00',
  },
  {
    name: 'Hủ Tiếu Nam Vang Phố Thị (Demo) - Cách Mạng Tháng 8',
    district: 'Quận 10',
    street: '420 Cách Mạng Tháng 8',
    lat: 10.7814,
    lon: 106.6675,
    tags: 'Món Việt, Hủ Tiếu, Món Nước',
    minPrice: 45000,
    maxPrice: 75000,
    hours: '06:00 - 23:00',
  },
  {
    name: 'Bún Chả Phố Cổ (Demo) - Võ Văn Tần',
    district: 'Quận 3',
    street: '78 Võ Văn Tần',
    lat: 10.7768,
    lon: 106.6903,
    tags: 'Món Việt, Bún Chả, Món Bắc',
    minPrice: 55000,
    maxPrice: 90000,
    hours: '10:00 - 21:30',
  },
  {
    name: 'Lẩu Cá Kèo Miền Nam (Demo) - Bà Huyện Thanh Quan',
    district: 'Quận 3',
    street: '87 Bà Huyện Thanh Quan',
    lat: 10.7795,
    lon: 106.6848,
    tags: 'Món Việt, Lẩu, Hải Sản',
    minPrice: 120000,
    maxPrice: 280000,
    hours: '10:30 - 22:30',
  },
  {
    name: 'Ốc Đêm Phố Biển (Demo) - Nguyễn Trãi',
    district: 'Quận 1',
    street: '212B Nguyễn Trãi',
    lat: 10.7662,
    lon: 106.6887,
    tags: 'Hải Sản, Ốc, Ăn Đêm',
    minPrice: 70000,
    maxPrice: 220000,
    hours: '15:00 - 23:30',
  },
  {
    name: 'Bánh Mì Sài Gòn Xưa (Demo) - Lê Thị Riêng',
    district: 'Quận 1',
    street: '26 Lê Thị Riêng',
    lat: 10.7716,
    lon: 106.6922,
    tags: 'Món Việt, Bánh Mì, Mang Đi',
    minPrice: 50000,
    maxPrice: 68000,
    hours: '06:00 - 22:00',
  },
  {
    name: 'Gỏi Cuốn Vườn Xanh (Demo) - Nguyễn Đình Chiểu',
    district: 'Quận 3',
    street: '312 Nguyễn Đình Chiểu',
    lat: 10.7743,
    lon: 106.6861,
    tags: 'Món Việt, Gỏi Cuốn, Thanh Đạm',
    minPrice: 35000,
    maxPrice: 65000,
    hours: '09:30 - 20:30',
  },
  {
    name: 'Bếp Chay Sen Vàng (Demo) - Điện Biên Phủ',
    district: 'Quận Bình Thạnh',
    street: '155 Điện Biên Phủ',
    lat: 10.7991,
    lon: 106.7118,
    tags: 'Món Chay, Thanh Đạm, Cơm Chay',
    minPrice: 40000,
    maxPrice: 95000,
    hours: '08:00 - 21:00',
  },
  {
    name: 'Mì Quảng Hội An (Demo) - Phan Xích Long',
    district: 'Quận Phú Nhuận',
    street: '164 Phan Xích Long',
    lat: 10.7998,
    lon: 106.6873,
    tags: 'Món Việt, Mì Quảng, Món Miền Trung',
    minPrice: 45000,
    maxPrice: 75000,
    hours: '07:00 - 21:30',
  },
  {
    name: 'Bò Né Chảo Nóng (Demo) - Nguyễn Thượng Hiền',
    district: 'Quận 3',
    street: '58 Nguyễn Thượng Hiền',
    lat: 10.7749,
    lon: 106.6821,
    tags: 'Món Việt, Bò Né, Ăn Sáng',
    minPrice: 45000,
    maxPrice: 85000,
    hours: '06:30 - 22:00',
  },
  {
    name: 'Cơm Gà Xối Mỡ Phố Thị (Demo) - Sư Vạn Hạnh',
    district: 'Quận 10',
    street: '518 Sư Vạn Hạnh',
    lat: 10.7725,
    lon: 106.6689,
    tags: 'Món Việt, Cơm Gà, Ăn Trưa',
    minPrice: 45000,
    maxPrice: 70000,
    hours: '10:00 - 22:00',
  },
  {
    name: 'Dimsum Phố Hoa (Demo) - Trần Hưng Đạo',
    district: 'Quận 5',
    street: '390 Trần Hưng Đạo B',
    lat: 10.7544,
    lon: 106.6708,
    tags: 'Món Hoa, Dimsum, Điểm Tâm',
    minPrice: 65000,
    maxPrice: 180000,
    hours: '07:30 - 22:00',
  },
  {
    name: 'Sushi Sakura Bếp Nhật (Demo) - Đông Du',
    district: 'Quận 1',
    street: '40 Đông Du',
    lat: 10.7764,
    lon: 106.7042,
    tags: 'Món Nhật, Sushi, Sashimi',
    minPrice: 150000,
    maxPrice: 450000,
    hours: '10:30 - 22:30',
  },
  {
    name: 'Bếp Nướng Hàn Quốc (Demo) - Nguyễn Thị Minh Khai',
    district: 'Quận 1',
    street: '18 Nguyễn Thị Minh Khai',
    lat: 10.7859,
    lon: 106.7024,
    tags: 'Món Hàn, Nướng BBQ, Lẩu',
    minPrice: 180000,
    maxPrice: 420000,
    hours: '10:00 - 22:00',
  },
  {
    name: 'Bếp Thái Tomyum (Demo) - Lê Thánh Tôn',
    district: 'Quận 1',
    street: '29 Lê Thánh Tôn',
    lat: 10.7794,
    lon: 106.7031,
    tags: 'Món Thái, Tomyum, Gỏi',
    minPrice: 90000,
    maxPrice: 250000,
    hours: '10:30 - 22:00',
  },
  {
    name: 'Bistro Pizza Sài Gòn (Demo) - Hai Bà Trưng',
    district: 'Quận 1',
    street: '151B Hai Bà Trưng',
    lat: 10.7842,
    lon: 106.6966,
    tags: 'Món Ý, Pizza, Pasta',
    minPrice: 180000,
    maxPrice: 480000,
    hours: '10:00 - 22:30',
  },
  {
    name: 'Cà Phê Trứng Phố Sông (Demo) - Tôn Đức Thắng',
    district: 'Quận 1',
    street: '35 Tôn Đức Thắng',
    lat: 10.7751,
    lon: 106.7063,
    tags: 'Cà Phê, Tráng Miệng, Đồ Uống',
    minPrice: 40000,
    maxPrice: 75000,
    hours: '07:00 - 23:00',
  },
  {
    name: 'Chè Khúc Bạch Vườn Nhỏ (Demo) - Phan Đình Phùng',
    district: 'Quận Phú Nhuận',
    street: '92 Phan Đình Phùng',
    lat: 10.7945,
    lon: 106.6805,
    tags: 'Tráng Miệng, Chè, Ăn Vặt',
    minPrice: 25000,
    maxPrice: 55000,
    hours: '13:00 - 22:30',
  },
  {
    name: 'Bánh Cuốn Nóng Phố Bắc (Demo) - Đinh Tiên Hoàng',
    district: 'Quận 1',
    street: '127 Đinh Tiên Hoàng',
    lat: 10.7905,
    lon: 106.6979,
    tags: 'Món Việt, Bánh Cuốn, Ăn Sáng',
    minPrice: 40000,
    maxPrice: 70000,
    hours: '06:30 - 21:00',
  },
  {
    name: 'Cháo Sườn Đêm Sài Gòn (Demo) - Nguyễn Trãi',
    district: 'Quận 1',
    street: '281 Nguyễn Trãi',
    lat: 10.7647,
    lon: 106.6869,
    tags: 'Món Việt, Cháo, Ăn Đêm',
    minPrice: 45000,
    maxPrice: 85000,
    hours: '07:00 - 02:00',
  },
  {
    name: 'Bún Riêu Chợ Bến Thành (Demo) - Phan Bội Châu',
    district: 'Quận 1',
    street: '4 Phan Bội Châu',
    lat: 10.7728,
    lon: 106.6987,
    tags: 'Món Việt, Bún Riêu, Ăn Trưa',
    minPrice: 45000,
    maxPrice: 70000,
    hours: '07:00 - 19:00',
  },
  {
    name: 'Lẩu Bò Thảo Nguyên (Demo) - Phan Văn Trị',
    district: 'Quận Bình Thạnh',
    street: '162 Phan Văn Trị',
    lat: 10.8112,
    lon: 106.6951,
    tags: 'Món Việt, Lẩu Bò, Nhóm Bạn',
    minPrice: 120000,
    maxPrice: 260000,
    hours: '11:00 - 23:00',
  },
  {
    name: 'Cơm Niêu Gia Đình (Demo) - Tú Xương',
    district: 'Quận 3',
    street: '27 Tú Xương',
    lat: 10.7798,
    lon: 106.6889,
    tags: 'Món Việt, Cơm Niêu, Gia Đình',
    minPrice: 100000,
    maxPrice: 260000,
    hours: '10:00 - 22:00',
  },
  {
    name: 'Bánh Canh Cua Phố Biển (Demo) - Tô Hiến Thành',
    district: 'Quận 10',
    street: '210 Tô Hiến Thành',
    lat: 10.7791,
    lon: 106.6634,
    tags: 'Món Việt, Bánh Canh Cua, Hải Sản',
    minPrice: 55000,
    maxPrice: 95000,
    hours: '14:00 - 22:00',
  },
  {
    name: 'Xôi Gà Đêm Bình Thạnh (Demo) - Vũ Tùng',
    district: 'Quận Bình Thạnh',
    street: '318 Vũ Tùng',
    lat: 10.8017,
    lon: 106.6986,
    tags: 'Món Việt, Xôi, Ăn Đêm',
    minPrice: 30000,
    maxPrice: 55000,
    hours: '16:00 - 23:59',
  },
  {
    name: 'Tàu Hũ Đá Phố Nhỏ (Demo) - Trần Quang Khải',
    district: 'Quận 1',
    street: '74 Trần Quang Khải',
    lat: 10.7908,
    lon: 106.6924,
    tags: 'Tráng Miệng, Tàu Hũ, Cà Phê',
    minPrice: 25000,
    maxPrice: 50000,
    hours: '10:00 - 22:30',
  },
  {
    name: 'Bún Đậu Mắm Tôm Phố Cổ (Demo) - Cống Quỳnh',
    district: 'Quận 1',
    street: '102/26 Cống Quỳnh',
    lat: 10.7681,
    lon: 106.6884,
    tags: 'Món Việt, Bún Đậu, Món Bắc',
    minPrice: 55000,
    maxPrice: 95000,
    hours: '10:00 - 21:30',
  },
];

const DISH_TEMPLATES = [
  {
    suffix: 'Đặc Biệt',
    desc: 'Phần ăn đầy đặn với nguyên liệu tươi mới chế biến trong ngày.',
    cal: 520,
    veg: false,
    featured: true,
    mult: 1.0,
  },
  {
    suffix: 'Truyền Thống',
    desc: 'Hương vị nguyên bản đậm đà, phù hợp bữa ăn hằng ngày.',
    cal: 430,
    veg: false,
    featured: false,
    mult: 0.8,
  },
  {
    suffix: 'Thanh Đạm / Rau Củ',
    desc: 'Phiên bản nhẹ nhàng kết hợp rau củ tươi theo mùa.',
    cal: 340,
    veg: true,
    featured: false,
    mult: 0.75,
  },
  {
    suffix: 'Combo Kèm Đồ Uống',
    desc: 'Phần chính kết hợp thức uống mát lạnh tiết kiệm cho bữa trưa.',
    cal: 610,
    veg: false,
    featured: true,
    mult: 1.15,
  },
];

const DEMO_USER_PROFILES = [
  {
    username: 'demo_minhanh',
    firstName: 'Minh Anh',
    lastName: 'Nguyễn',
    prefs: ['Phở', 'Món Việt', 'Cà Phê'],
    budget: 'medium',
    spicy: 0.4,
    sweet: 0.5,
    sour: 0.6,
    salty: 0.5,
    umami: 0.8,
    bitter: 0.3,
  },
  {
    username: 'demo_hoangnam',
    firstName: 'Hoàng Nam',
    lastName: 'Trần',
    prefs: ['Lẩu', 'Nướng BBQ', 'Hải Sản'],
    budget: 'fine_dining',
    spicy: 0.8,
    sweet: 0.3,
    sour: 0.5,
    salty: 0.6,
    umami: 0.9,
    bitter: 0.2,
  },
  {
    username: 'demo_thuhuyen',
    firstName: 'Thu Huyền',
    lastName: 'Lê',
    prefs: ['Món Chay', 'Thanh Đạm', 'Tráng Miệng'],
    budget: 'budget',
    spicy: 0.2,
    sweet: 0.6,
    sour: 0.4,
    salty: 0.4,
    umami: 0.7,
    bitter: 0.3,
  },
  {
    username: 'demo_quocbao',
    firstName: 'Quốc Bảo',
    lastName: 'Phạm',
    prefs: ['Cơm Tấm', 'Bánh Mì', 'Món Bắc'],
    budget: 'budget',
    spicy: 0.5,
    sweet: 0.4,
    sour: 0.4,
    salty: 0.7,
    umami: 0.8,
    bitter: 0.2,
  },
  {
    username: 'demo_ngoclinh',
    firstName: 'Ngọc Linh',
    lastName: 'Võ',
    prefs: ['Món Nhật', 'Sushi', 'Món Ý'],
    budget: 'fine_dining',
    spicy: 0.3,
    sweet: 0.4,
    sour: 0.5,
    salty: 0.5,
    umami: 0.9,
    bitter: 0.4,
  },
  {
    username: 'demo_tuankiet',
    firstName: 'Tuấn Kiệt',
    lastName: 'Đặng',
    prefs: ['Bún Bò', 'Món Thái', 'Ốc'],
    budget: 'medium',
    spicy: 0.9,
    sweet: 0.4,
    sour: 0.8,
    salty: 0.6,
    umami: 0.7,
    bitter: 0.2,
  },
  {
    username: 'demo_khanhvy',
    firstName: 'Khánh Vy',
    lastName: 'Bùi',
    prefs: ['Cà Phê', 'Chè', 'Ăn Vặt'],
    budget: 'budget',
    spicy: 0.2,
    sweet: 0.8,
    sour: 0.5,
    salty: 0.3,
    umami: 0.5,
    bitter: 0.5,
  },
  {
    username: 'demo_ducmanh',
    firstName: 'Đức Mạnh',
    lastName: 'Hoàng',
    prefs: ['Mì Quảng', 'Hủ Tiếu', 'Bánh Canh Cua'],
    budget: 'medium',
    spicy: 0.6,
    sweet: 0.5,
    sour: 0.5,
    salty: 0.6,
    umami: 0.8,
    bitter: 0.2,
  },
  {
    username: 'demo_phuongthao',
    firstName: 'Phương Thảo',
    lastName: 'Đỗ',
    prefs: ['Dimsum', 'Món Hoa', 'Gỏi Cuốn'],
    budget: 'medium',
    spicy: 0.3,
    sweet: 0.5,
    sour: 0.4,
    salty: 0.5,
    umami: 0.8,
    bitter: 0.3,
  },
  {
    username: 'demo_anhkhoa',
    firstName: 'Anh Khoa',
    lastName: 'Huỳnh',
    prefs: ['Bò Né', 'Cơm Gà', 'Ăn Đêm'],
    budget: 'budget',
    spicy: 0.5,
    sweet: 0.4,
    sour: 0.3,
    salty: 0.7,
    umami: 0.8,
    bitter: 0.2,
  },
  {
    username: 'demo_thanhnhan',
    firstName: 'Thanh Nhàn',
    lastName: 'Phan',
    prefs: ['Bánh Xèo', 'Bún Riêu', 'Cơm Niêu'],
    budget: 'medium',
    spicy: 0.4,
    sweet: 0.5,
    sour: 0.6,
    salty: 0.5,
    umami: 0.8,
    bitter: 0.2,
  },
  {
    username: 'demo_vanhung',
    firstName: 'Văn Hùng',
    lastName: 'Lý',
    prefs: ['Bún Đậu', 'Lẩu Bò', 'Xôi'],
    budget: 'budget',
    spicy: 0.7,
    sweet: 0.3,
    sour: 0.5,
    salty: 0.7,
    umami: 0.8,
    bitter: 0.2,
  },
];

const DEMO_REVIEW_COMMENTS = [
  'Món ăn lên nhanh, nước dùng đậm đà, quán sạch sẽ và nhân viên thân thiện.',
  'Không gian thoáng mát, giá cả hợp lý so với khu vực trung tâm.',
  'Hương vị chuẩn vị truyền thống, phần ăn vừa vặn cho bữa trưa.',
  'Rất ấn tượng với cách nêm nếm tinh tế, sẽ quay lại cùng bạn bè.',
];

function slugifyAscii(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildDemoSeedDataset(now: Date = new Date()): DemoSeedDataset {
  const passwordHash = bcrypt.hashSync('GastroDemo@2026', 10);

  // 1. 30 Demo Restaurants
  const restaurants = DEMO_RESTAURANT_TEMPLATES.map((tpl, idx) => {
    const num = String(idx + 1).padStart(3, '0');
    const extId = `demo-rest-${num}`;
    const _id = deterministicObjectId('restaurant', extId);
    const slug = slugifyAscii(tpl.name);
    return {
      _id,
      externalSource: DEMO_EXTERNAL_SOURCE,
      externalSourceId: extId,
      isDemo: true,
      tenQuan: tpl.name,
      cityId: 'hcmc',
      diaChi: `${tpl.street}, ${tpl.district}, TP. HCM`,
      gioMoCua: tpl.hours,
      giaCa: `${tpl.minPrice.toLocaleString('vi-VN')}đ - ${tpl.maxPrice.toLocaleString('vi-VN')}đ`,
      tags: tpl.tags,
      lat: tpl.lat,
      lon: tpl.lon,
      location: { type: 'Point', coordinates: [tpl.lon, tpl.lat] },
      diemKhongGian: 4.3,
      diemViTri: 4.5,
      diemChatLuong: 4.6,
      diemPhucVu: 4.4,
      diemGiaCa: 4.3,
      diemTrungBinh: 4.5,
      rating: 4.5,
      rawRating: 4.5,
      ratingScale: '5_point',
      _ratingNormalized: true,
      ratingSource: 'user_reviews',
      reviewsCount: 4,
      foodyReviewsCount: 0,
      avatarUrl: `https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=800&q=80&sig=${idx + 1}`,
      urlGoc: `https://gastrowise.demo/restaurants/${slug}`,
      slug,
      description: `${tpl.name} phục vụ các món ${tpl.tags.toLowerCase()} tại ${tpl.district}, TP. HCM.`,
      contactPhone: `02838${String(10000 + idx).padStart(5, '0')}`,
      status: 'open',
      requiresManualReview: false,
      isVerified: false,
      isFeatured: idx < 8,
      ingestionBatchId: DEMO_SEED_BATCH_ID,
      createdAt: now,
      updatedAt: now,
    };
  });

  // 2. 120 Demo Menu Items (4 per restaurant)
  const menuItems: Array<Record<string, unknown>> = [];
  let dishSeq = 1;
  for (let rIdx = 0; rIdx < restaurants.length; rIdx++) {
    const rest = restaurants[rIdx];
    const tpl = DEMO_RESTAURANT_TEMPLATES[rIdx];
    const baseName = tpl.name.split(' - ')[0];
    const basePrice =
      Math.round((tpl.minPrice + tpl.maxPrice) / 2 / 1000) * 1000;
    const tagList = tpl.tags.split(',').map((t) => t.trim());

    for (let dIdx = 0; dIdx < DISH_TEMPLATES.length; dIdx++) {
      const dt = DISH_TEMPLATES[dIdx];
      const extId = `demo-dish-${String(dishSeq).padStart(3, '0')}`;
      dishSeq++;
      menuItems.push({
        _id: deterministicObjectId('menu_item', extId),
        restaurantId: rest._id,
        name: `${baseName} (${dt.suffix})`,
        description: dt.desc,
        price: Math.round((basePrice * dt.mult) / 1000) * 1000,
        image: rest.avatarUrl,
        isVegetarian: dt.veg,
        calories: dt.cal,
        tags: tagList,
        isAvailable: true,
        isFeatured: dt.featured,
        externalSource: DEMO_EXTERNAL_SOURCE,
        externalSourceId: extId,
        isDemo: true,
        ingestionBatchId: DEMO_SEED_BATCH_ID,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // 3. 12 Demo Users
  const users = DEMO_USER_PROFILES.map((u, idx) => {
    const _id = deterministicObjectId('user', u.username);
    const saved = [
      restaurants[(idx * 2) % restaurants.length]._id,
      restaurants[(idx * 2 + 1) % restaurants.length]._id,
    ];
    return {
      _id,
      username: u.username,
      email: `${u.username}@gastrowise.demo`,
      password: passwordHash,
      firstName: u.firstName,
      lastName: u.lastName,
      role: 'user',
      preferences: u.prefs,
      savedRestaurants: saved,
      status: 'active',
      isDemo: true,
      ingestionBatchId: DEMO_SEED_BATCH_ID,
      createdAt: now,
      updatedAt: now,
    };
  });

  // 4. 120 Demo Reviews (4 unique users per demo restaurant, respecting uniq_user_restaurant_review)
  const reviews: Array<Record<string, unknown>> = [];
  for (let rIdx = 0; rIdx < restaurants.length; rIdx++) {
    const rest = restaurants[rIdx];
    let ratingSum = 0;
    for (let k = 0; k < 4; k++) {
      const uIdx = (rIdx + k) % users.length;
      const user = users[uIdx];
      const score = k % 2 === 0 ? 5 : 4;
      ratingSum += score;
      const revKey = `demo-rev-${String(rIdx + 1).padStart(3, '0')}-${k + 1}`;
      reviews.push({
        _id: deterministicObjectId('review', revKey),
        tenQuan: rest.tenQuan,
        urlGoc: rest.urlGoc,
        diemReview: score,
        noiDung: DEMO_REVIEW_COMMENTS[(rIdx + k) % DEMO_REVIEW_COMMENTS.length],
        aiSentimentLabel: 'LABEL_2',
        aiSentimentScore: 0.92,
        hashtags: [
          '#demo',
          ...rest.tags.split(',').map((t) => `#${slugifyAscii(t)}`),
        ],
        userId: user._id,
        userName: `${user.firstName} ${user.lastName} (Demo)`,
        restaurantId: rest._id,
        images: [],
        likes: (rIdx + k) % 7,
        status: 'active',
        isFeatured: k === 0,
        isDemo: true,
        ingestionBatchId: DEMO_SEED_BATCH_ID,
        createdAt: now,
        updatedAt: now,
      });
    }
    rest.diemTrungBinh = Number((ratingSum / 4).toFixed(1));
    rest.rating = rest.diemTrungBinh;
    rest.rawRating = rest.diemTrungBinh;
  }

  // 5. 24 Demo Favorite Collections (2 per user)
  const favoriteCollections: Array<Record<string, unknown>> = [];
  for (let uIdx = 0; uIdx < users.length; uIdx++) {
    const user = users[uIdx];
    for (let cIdx = 0; cIdx < 2; cIdx++) {
      const favKey = `demo-fav-${uIdx + 1}-${cIdx + 1}`;
      favoriteCollections.push({
        _id: deterministicObjectId('favorite', favKey),
        userId: user._id,
        name:
          cIdx === 0 ? 'Quán ngon cuối tuần' : 'Địa điểm ăn trưa gần văn phòng',
        description: 'Bộ sưu tập quán ăn yêu thích tại TP. HCM.',
        isPublic: cIdx === 0,
        restaurantIds: [
          restaurants[(uIdx * 2 + cIdx) % restaurants.length]._id,
          restaurants[(uIdx * 2 + cIdx + 3) % restaurants.length]._id,
        ],
        isDemo: true,
        ingestionBatchId: DEMO_SEED_BATCH_ID,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // 6. 12 Demo Taste DNA Profiles (1 per user)
  const tasteDnaProfiles = DEMO_USER_PROFILES.map((u, idx) => ({
    _id: deterministicObjectId('taste_dna', u.username),
    userId: users[idx]._id,
    spicy: u.spicy,
    sweet: u.sweet,
    sour: u.sour,
    salty: u.salty,
    umami: u.umami,
    bitter: u.bitter,
    favoriteCuisines: u.prefs,
    dietaryRestrictions: u.prefs.includes('Món Chay') ? ['vegetarian'] : [],
    dislikedIngredients: [],
    budgetPreference: u.budget,
    confidenceScore: 0.85,
    interactionCount: 5,
    isDemo: true,
    ingestionBatchId: DEMO_SEED_BATCH_ID,
    createdAt: now,
    updatedAt: now,
  }));

  // 7. 60 Demo User Interactions (5 per user)
  const userInteractions: Array<Record<string, unknown>> = [];
  const eventTypes = [
    'view',
    'click',
    'favorite',
    'review_submit',
    'itinerary_add',
  ];
  for (let uIdx = 0; uIdx < users.length; uIdx++) {
    const user = users[uIdx];
    for (let eIdx = 0; eIdx < 5; eIdx++) {
      const rest = restaurants[(uIdx * 3 + eIdx) % restaurants.length];
      const intKey = `demo-int-${uIdx + 1}-${eIdx + 1}`;
      userInteractions.push({
        _id: deterministicObjectId('interaction', intKey),
        userId: user._id,
        sessionId: `demo-session-${uIdx + 1}`,
        eventType: eventTypes[eIdx],
        targetType: 'restaurant',
        targetId: String(rest._id),
        durationMs: 12000 + eIdx * 3500,
        metadata: { isDemo: true, source: DEMO_EXTERNAL_SOURCE },
        isDemo: true,
        ingestionBatchId: DEMO_SEED_BATCH_ID,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // 8. 12 Demo Itineraries (1 per user, 3 valid restaurant stops each)
  const itineraries = users.map((user, uIdx) => {
    const stops = [0, 1, 2].map((sIdx) => {
      const rest = restaurants[(uIdx * 2 + sIdx) % restaurants.length];
      const mealTypes = ['starter', 'main', 'dessert'];
      const times = [
        ['09:00', '10:00'],
        ['11:30', '12:45'],
        ['14:00', '15:00'],
      ];
      return {
        stop_id: `demo-stop-${uIdx + 1}-${sIdx + 1}`,
        restaurant_id: String(rest._id),
        order_index: sIdx + 1,
        restaurant_name: rest.tenQuan,
        restaurant_lat: rest.lat,
        restaurant_lng: rest.lon,
        restaurant_address: rest.diaChi,
        restaurant_rating: rest.diemTrungBinh,
        restaurant_image: rest.avatarUrl,
        meal_type: mealTypes[sIdx],
        arrival_time: times[sIdx][0],
        departure_time: times[sIdx][1],
        dining_duration_mins: 60,
        transit_time_mins: 15,
        distance_to_next_km: 1.8,
        estimated_cost: 90000,
        tags: rest.tags,
      };
    });

    const firstStop = stops[0];
    return {
      _id: deterministicObjectId('itinerary', `demo-itin-${uIdx + 1}`),
      user_id: String(user._id),
      prompt: `Lịch trình ẩm thực Sài Gòn dành cho ${user.firstName}`,
      title: `Food Tour Sài Gòn #${uIdx + 1} - ${user.firstName}`,
      start_time: '09:00',
      end_time: '15:30',
      budget: 350000,
      start_location: {
        type: 'Point',
        coordinates: [firstStop.restaurant_lng, firstStop.restaurant_lat],
      },
      status: 'confirmed',
      stops,
      shareToken: `demo-share-${uIdx + 1}`,
      reminderEnabled: false,
      reminderTime: '30_MIN',
      co2SavedKg: 1.8,
      total_distance_km: 4.5,
      total_duration_mins: 210,
      total_cost: 270000,
      remaining_budget: 80000,
      isDemo: true,
      ingestionBatchId: DEMO_SEED_BATCH_ID,
      createdAt: now,
      updatedAt: now,
    };
  });

  return {
    batchId: DEMO_SEED_BATCH_ID,
    restaurants,
    menuItems,
    users,
    reviews,
    favoriteCollections,
    tasteDnaProfiles,
    userInteractions,
    itineraries,
  };
}

export function verifyDemoSeedIntegrity(
  dataset: DemoSeedDataset,
): DemoSeedExecutionReport['integrityChecks'] {
  const restIds = new Set(dataset.restaurants.map((r) => String(r._id)));
  const userIds = new Set(dataset.users.map((u) => String(u._id)));

  const allMenuItemsValidRestaurant = dataset.menuItems.every((m) =>
    restIds.has(String(m.restaurantId)),
  );
  const allReviewsValidRestaurantAndUser = dataset.reviews.every(
    (r) => restIds.has(String(r.restaurantId)) && userIds.has(String(r.userId)),
  );
  const pairSet = new Set(
    dataset.reviews.map((r) => `${String(r.userId)}|${String(r.restaurantId)}`),
  );
  const uniqueUserRestaurantReviewPairs =
    pairSet.size === dataset.reviews.length;

  const allFavoritesValidUserAndRestaurants = dataset.favoriteCollections.every(
    (f) =>
      userIds.has(String(f.userId)) &&
      Array.isArray(f.restaurantIds) &&
      f.restaurantIds.every((rid) => restIds.has(String(rid))),
  );
  const allTasteDnaValidUser = dataset.tasteDnaProfiles.every((t) =>
    userIds.has(String(t.userId)),
  );
  const allInteractionsValidUser = dataset.userInteractions.every((i) =>
    userIds.has(String(i.userId)),
  );
  const allItinerariesValidUserAndStops = dataset.itineraries.every(
    (it) =>
      userIds.has(String(it.user_id)) &&
      Array.isArray(it.stops) &&
      it.stops.every((s: Record<string, unknown>) =>
        restIds.has(String(s.restaurant_id)),
      ),
  );

  return {
    allMenuItemsValidRestaurant,
    allReviewsValidRestaurantAndUser,
    allFavoritesValidUserAndRestaurants,
    allTasteDnaValidUser,
    allInteractionsValidUser,
    allItinerariesValidUserAndStops,
    uniqueUserRestaurantReviewPairs,
  };
}

async function seedSingleCollection(
  db: Db,
  dbName: string,
  collectionName: string,
  docs: Array<Record<string, unknown>>,
  dryRun: boolean,
): Promise<CollectionSeedPlanResult> {
  const col = db.collection<Record<string, unknown>>(collectionName);
  const ids = docs.map((d) => d._id as ObjectId);
  const existingTotal = await col.countDocuments();
  const existingDemoCount = await col.countDocuments({ isDemo: true });
  const existingMatched = await col
    .find({ _id: { $in: ids } }, { projection: { _id: 1 } })
    .toArray();
  const existingIdSet = new Set(existingMatched.map((d) => String(d._id)));
  const toInsert = docs.filter((d) => !existingIdSet.has(String(d._id)));

  let insertedCount = 0;
  if (!dryRun && toInsert.length > 0) {
    const ops = toInsert.map((doc) => ({
      updateOne: {
        filter: { _id: doc._id as ObjectId },
        update: { $setOnInsert: doc },
        upsert: true,
      },
    }));
    const res = await col.bulkWrite(ops, { ordered: false });
    insertedCount = res.upsertedCount;
  }

  return {
    database: dbName,
    collection: collectionName,
    existingTotal,
    existingDemoCount,
    targetDemoCount: docs.length,
    plannedInserts: toInsert.length,
    skippedExisting: docs.length - toInsert.length,
    insertedCount,
  };
}

export async function executeDemoSeeding(params: {
  coreDb: Db;
  planningDb: Db;
  coreDbName: string;
  planningDbName: string;
  mode: 'dry-run' | 'apply';
}): Promise<DemoSeedExecutionReport> {
  const dataset = buildDemoSeedDataset();
  const integrityChecks = verifyDemoSeedIntegrity(dataset);
  const dryRun = params.mode !== 'apply';

  const nonDemoFilter = { isDemo: { $ne: true } };
  const nonDemoRestaurantsBefore = dryRun
    ? undefined
    : await params.coreDb
        .collection<Record<string, unknown>>('restaurants')
        .countDocuments(nonDemoFilter);
  const nonDemoItinerariesBefore = dryRun
    ? undefined
    : await params.planningDb
        .collection<Record<string, unknown>>('itineraries')
        .countDocuments(nonDemoFilter);

  const collections: CollectionSeedPlanResult[] = [
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'restaurants',
      dataset.restaurants,
      dryRun,
    ),
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'menu_items',
      dataset.menuItems,
      dryRun,
    ),
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'users',
      dataset.users,
      dryRun,
    ),
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'reviews',
      dataset.reviews,
      dryRun,
    ),
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'favoritecollections',
      dataset.favoriteCollections,
      dryRun,
    ),
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'taste_dna_profiles',
      dataset.tasteDnaProfiles,
      dryRun,
    ),
    await seedSingleCollection(
      params.coreDb,
      params.coreDbName,
      'user_interactions',
      dataset.userInteractions,
      dryRun,
    ),
    await seedSingleCollection(
      params.planningDb,
      params.planningDbName,
      'itineraries',
      dataset.itineraries,
      dryRun,
    ),
  ];

  let databasePreservation: DatabasePreservationStatus;
  if (dryRun) {
    databasePreservation = {
      status: 'not_verified',
      note: 'Dry-run mode executed no writes; $setOnInsert strategy only inserts missing deterministic _id documents and never updates or deletes existing records.',
    };
  } else {
    const nonDemoRestaurantsAfter = await params.coreDb
      .collection<Record<string, unknown>>('restaurants')
      .countDocuments(nonDemoFilter);
    const nonDemoItinerariesAfter = await params.planningDb
      .collection<Record<string, unknown>>('itineraries')
      .countDocuments(nonDemoFilter);
    const unchanged =
      nonDemoRestaurantsBefore === nonDemoRestaurantsAfter &&
      nonDemoItinerariesBefore === nonDemoItinerariesAfter;
    databasePreservation = {
      status: unchanged ? 'verified_unchanged' : 'mismatch',
      note: unchanged
        ? 'Verified non-demo restaurant and itinerary document counts remained identical before and after apply.'
        : 'Non-demo document count changed during apply; investigate immediately.',
      nonDemoRestaurantsBefore,
      nonDemoRestaurantsAfter,
      nonDemoItinerariesBefore,
      nonDemoItinerariesAfter,
    };
  }

  return {
    mode: params.mode,
    batchId: dataset.batchId,
    coreDbName: params.coreDbName,
    planningDbName: params.planningDbName,
    collections,
    integrityChecks,
    databasePreservation,
  };
}
