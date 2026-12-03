import {
  extractBalancedJsonObject,
  extractFoodySlugsFromHtml,
  sanitizeFoodyInitData,
} from './acquire-foody-public';
import { runOfflineDryRun } from './offline-dry-run';

describe('M10.2.3 Foody Public Acquisition & Offline Dry-Run', () => {
  it('extracts restaurant slugs while filtering navigation and district links', () => {
    const html = `
      <a href="/ho-chi-minh/pho-hoa-pasteur">Pho Hoa</a>
      <a href="/ho-chi-minh/khu-vuc-quan-1">Quan 1</a>
      <a href="/ho-chi-minh/binh-luan">Reviews</a>
      <a href="/ho-chi-minh/hanuri-quan-an-han-quoc">Hanuri</a>
      <a href="/ho-chi-minh/pho-hoa-pasteur">Duplicate</a>
    `;
    expect(extractFoodySlugsFromHtml(html)).toEqual([
      'pho-hoa-pasteur',
      'hanuri-quan-an-han-quoc',
    ]);
  });

  it('extracts balanced JSON from var initData = {...}; with nested braces and strings', () => {
    const html = `<script>var initData = {"RestaurantID": 1361, "Name": "Quán {A}", "PictureModel": {"ImageUrl": "https://img.example.com/a.jpg"}};</script>`;
    const parsed = extractBalancedJsonObject(html, 'var initData =');
    expect(parsed).toEqual({
      RestaurantID: 1361,
      Name: 'Quán {A}',
      PictureModel: { ImageUrl: 'https://img.example.com/a.jpg' },
    });
  });

  it('strips phone/contact fields and attaches provenance metadata', () => {
    const sanitized = sanitizeFoodyInitData(
      {
        RestaurantID: 42888,
        Name: 'Hanuri',
        Phone: '0901234567',
        Mobile: '0901234567',
        AvgRating: 7.028,
      },
      'https://www.foody.vn/ho-chi-minh/hanuri-quan-an-han-quoc',
      '2026-12-03T02:46:26.856Z',
    );
    expect(sanitized).not.toHaveProperty('Phone');
    expect(sanitized).not.toHaveProperty('Mobile');
    expect(sanitized._provenance).toEqual({
      source: 'foody',
      sourceUrl: 'https://www.foody.vn/ho-chi-minh/hanuri-quan-an-han-quoc',
      retrievedAt: '2026-12-03T02:46:26.856Z',
      acquisitionMethod: 'live_public_html',
    });
  });

  it('runs M10.2.2 dry-run purely offline without database connections', () => {
    const raw = JSON.stringify([
      {
        RestaurantID: 42888,
        Name: 'Hanuri - Quán Ăn Hàn Quốc',
        Address: '736 Sư Vạn Hạnh, P. 12',
        District: 'Quận 10',
        CityID: 217,
        City: 'TP. HCM',
        Latitude: 10.772088,
        Longtitude: 106.6696668,
        AvgRating: 7.028,
        TotalReview: 1459,
        PriceMin: 50000,
        PriceMax: 110000,
        Cuisines: [{ Name: 'Món Hàn' }],
        PictureModel: {
          ImageUrl: 'https://down-vn.img.susercontent.com/sample.jpg',
        },
        MicrositeUrl: '/ho-chi-minh/hanuri-quan-an-han-quoc',
        ResUrlRewrite: 'hanuri-quan-an-han-quoc',
      },
    ]);

    const result = runOfflineDryRun(raw, 'test_offline', 'batch_test_1');
    expect(result.databaseConnected).toBe(false);
    expect(result.rawRecordCount).toBe(1);
    expect(result.validRestaurants).toBe(1);
    expect(result.rejectedCount).toBe(0);
    expect(result.plannedInserts).toBe(1);
    expect(result.ambiguousRatingScales).toBe(0);
  });
});
