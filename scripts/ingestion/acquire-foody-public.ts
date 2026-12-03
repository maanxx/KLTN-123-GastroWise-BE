import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface DatasetManifest {
  datasetId: string;
  source: 'foody' | 'shopeefood' | 'combined';
  acquisitionMode: 'live_public' | 'authorized_capture' | 'blocked';
  acquiredAt: string;
  sourceUrls: string[];
  rawRecordCount: number;
  restaurantRecordCount: number;
  menuItemRecordCount: number;
  sha256: string;
  toolVersion: string;
  limitations: string[];
}

export interface FoodyAcquisitionOptions {
  limit?: number;
  delayMs?: number;
  outDir?: string;
  listingUrl?: string;
}

const DEFAULT_LISTING_URL = 'https://www.foody.vn/ho-chi-minh/quan-an';
const NON_RESTAURANT_SLUGS = new Set([
  'binh-luan',
  'bo-suu-tap',
  'bo-suu-tap-hinh-anh',
  'coupon',
  'hinh-anh',
  'khuyen-mai',
  '48-quan',
  'quan-an',
  'food',
  'giao-tan-noi',
]);

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export function extractFoodySlugsFromHtml(html: string): string[] {
  const regex = /href="\/ho-chi-minh\/([a-z0-9-]+)"/gi;
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const slug = match[1].toLowerCase();
    if (
      slug.length < 4 ||
      NON_RESTAURANT_SLUGS.has(slug) ||
      slug.startsWith('khu-vuc-') ||
      slug.startsWith('loai-hinh-')
    ) {
      continue;
    }
    seen.add(slug);
  }
  return Array.from(seen);
}

export function extractBalancedJsonObject(
  source: string,
  marker: string,
): Record<string, unknown> | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const braceStart = source.indexOf('{', idx + marker.length);
  if (braceStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = braceStart; i < source.length; i++) {
    const ch = source[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const jsonStr = source.slice(braceStart, i + 1);
        try {
          const parsed = JSON.parse(jsonStr);
          return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function sanitizeFoodyInitData(
  raw: Record<string, unknown>,
  sourceUrl: string,
  retrievedAt: string,
): Record<string, unknown> {
  // Strip any personal/contact fields (Phone, Mobile, Owner info) before storing raw snapshot
  return {
    RestaurantID: raw.RestaurantID,
    Name: raw.Name,
    Address: raw.Address,
    District: raw.District,
    DistrictID: raw.DistrictID,
    CityID: raw.CityID,
    City: raw.City,
    Area: raw.Area,
    Latitude: raw.Latitude,
    Longtitude: raw.Longtitude,
    AvgRating: raw.AvgRating,
    AvgPointList: Array.isArray(raw.AvgPointList) ? raw.AvgPointList : [],
    TotalReview: raw.TotalReview,
    PriceMin: raw.PriceMin,
    PriceMax: raw.PriceMax,
    OpeningTime: Array.isArray(raw.OpeningTime) ? raw.OpeningTime : [],
    Cuisines: Array.isArray(raw.Cuisines) ? raw.Cuisines : [],
    LstCategory: Array.isArray(raw.LstCategory) ? raw.LstCategory : [],
    MetaKeywords: raw.MetaKeywords,
    MicrositeUrl: raw.MicrositeUrl || sourceUrl,
    ResUrlRewrite: raw.ResUrlRewrite,
    PictureModel:
      raw.PictureModel && typeof raw.PictureModel === 'object'
        ? {
            ImageUrl: (raw.PictureModel as Record<string, unknown>).ImageUrl,
            FullSizeImageUrl: (raw.PictureModel as Record<string, unknown>)
              .FullSizeImageUrl,
          }
        : undefined,
    IsActive: raw.IsActive,
    IsDelete: raw.IsDelete,
    RestaurantStatus: raw.RestaurantStatus,
    _provenance: {
      source: 'foody',
      sourceUrl,
      retrievedAt,
      acquisitionMethod: 'live_public_html',
    },
  };
}

export function computeSha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

async function fetchTextWithGuard(url: string): Promise<{
  ok: boolean;
  status: number;
  text: string;
  blockedReason?: string;
}> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'vi-VN,vi;q=0.9',
    },
  });
  const text = await res.text();
  if (res.status === 403 || res.status === 429) {
    return {
      ok: false,
      status: res.status,
      text,
      blockedReason: `HTTP ${res.status} access restriction`,
    };
  }
  const lower = text.toLowerCase();
  if (
    lower.includes('recaptcha/api.js') ||
    lower.includes('cf-turnstile') ||
    lower.includes('challenge-platform')
  ) {
    return {
      ok: false,
      status: res.status,
      text,
      blockedReason: 'CAPTCHA / anti-bot challenge detected; stopping politely',
    };
  }
  return { ok: res.ok, status: res.status, text };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function acquireFoodyPublicDataset(
  options: FoodyAcquisitionOptions = {},
): Promise<{ manifest: DatasetManifest; snapshotPath: string; manifestPath: string }> {
  const limit = options.limit ?? 20;
  const delayMs = options.delayMs ?? 1200;
  const outDir = options.outDir ?? path.resolve(process.cwd(), '.temp/datasets/foody');
  const listingUrl = options.listingUrl ?? DEFAULT_LISTING_URL;

  const listingRes = await fetchTextWithGuard(listingUrl);
  if (!listingRes.ok) {
    throw new Error(
      `Foody listing acquisition stopped (${listingRes.blockedReason || `HTTP ${listingRes.status}`})`,
    );
  }

  const slugs = extractFoodySlugsFromHtml(listingRes.text).slice(0, limit);
  const records: Array<Record<string, unknown>> = [];
  const sourceUrls: string[] = [listingUrl];
  const limitations: string[] = [
    'Menu items on Foody /thuc-don are client-side rendered and not available in static public HTML without browser automation; menuItemRecordCount is 0.',
  ];

  for (const slug of slugs) {
    const pageUrl = `https://www.foody.vn/ho-chi-minh/${slug}`;
    await sleep(delayMs);
    const pageRes = await fetchTextWithGuard(pageUrl);
    if (!pageRes.ok) {
      limitations.push(
        `Stopped or skipped ${pageUrl}: ${pageRes.blockedReason || `HTTP ${pageRes.status}`}`,
      );
      if (pageRes.blockedReason) break;
      continue;
    }

    const initData = extractBalancedJsonObject(pageRes.text, 'var initData =');
    if (!initData || !initData.RestaurantID || !initData.Name) {
      limitations.push(`No parseable initData on ${pageUrl}`);
      continue;
    }

    records.push(
      sanitizeFoodyInitData(initData, pageUrl, new Date().toISOString()),
    );
    sourceUrls.push(pageUrl);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const snapshotPath = path.join(outDir, 'foody_restaurants.json');
  const manifestPath = path.join(outDir, 'manifest.json');

  const snapshotContent = `${JSON.stringify(records, null, 2)}\n`;
  fs.writeFileSync(snapshotPath, snapshotContent, 'utf8');

  const acquiredAt = new Date().toISOString();
  const manifest: DatasetManifest = {
    datasetId: `foody_public_${acquiredAt.replace(/[-:]/g, '').slice(0, 15)}`,
    source: 'foody',
    acquisitionMode: 'live_public',
    acquiredAt,
    sourceUrls,
    rawRecordCount: records.length,
    restaurantRecordCount: records.length,
    menuItemRecordCount: 0,
    sha256: computeSha256(snapshotContent),
    toolVersion: 'm10.2.3-foody-public-adapter/1.0.0',
    limitations,
  };

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifest, snapshotPath, manifestPath };
}

if (require.main === module) {
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 20;
  acquireFoodyPublicDataset({ limit })
    .then(({ manifest, snapshotPath, manifestPath }) => {
      console.log(JSON.stringify({ snapshotPath, manifestPath, manifest }, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
