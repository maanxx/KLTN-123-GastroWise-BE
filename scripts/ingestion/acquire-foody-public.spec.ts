import {
  extractBalancedJsonObject,
  extractFoodySlugsFromHtml,
  sanitizeFoodyInitData,
} from './acquire-foody-public';
import { runOfflineDryRun } from './offline-dry-run';
import {
  resolveUpstreamRestaurantStatus,
  validateAndNormalizeRestaurantRecord,
} from '../../libs/shared/src/ingestion';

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
        IsActive: true,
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

  it('maps upstream statuses fail-closed and never leaks inactive or unknown statuses to open', () => {
    expect(resolveUpstreamRestaurantStatus({ IsActive: true, RestaurantStatus: 1 }, 0)).toMatchObject({
      status: 'open',
      requiresManualReview: false,
    });

    const foodyCaptured = resolveUpstreamRestaurantStatus(
      { IsActive: false, IsDelete: false, RestaurantStatus: 2 },
      0,
      '42888',
    );
    expect(foodyCaptured.status).toBe('closed');
    expect(foodyCaptured.requiresManualReview).toBe(true);
    expect(foodyCaptured.quarantineReason).toBe('UPSTREAM_INACTIVE_OR_UNVERIFIED_STATUS');
    expect(foodyCaptured.issue?.errorCode).toBe('UPSTREAM_INACTIVE_OR_UNVERIFIED_STATUS');

    const unverifiedCode2 = resolveUpstreamRestaurantStatus({ RestaurantStatus: 2 }, 0, '999');
    expect(unverifiedCode2.status).toBe('closed');
    expect(unverifiedCode2.requiresManualReview).toBe(true);
    expect(unverifiedCode2.issue?.errorCode).toBe('UNVERIFIED_RESTAURANT_STATUS');

    expect(resolveUpstreamRestaurantStatus({ RestaurantStatus: 3 }, 0)).toMatchObject({
      status: 'closed',
      requiresManualReview: true,
    });

    expect(resolveUpstreamRestaurantStatus({ status: 'open' }, 0)).toMatchObject({
      status: 'open',
      requiresManualReview: false,
    });
    expect(resolveUpstreamRestaurantStatus({ status: 'pending' }, 0)).toMatchObject({
      status: 'pending',
      requiresManualReview: true,
    });

    const unknown = resolveUpstreamRestaurantStatus({ status: 'mystery_state' }, 0, '777');
    expect(unknown.status).toBe('closed');
    expect(unknown.requiresManualReview).toBe(true);
    expect(unknown.issue?.errorCode).toBe('UNKNOWN_UPSTREAM_STATUS');

    const missingAll = resolveUpstreamRestaurantStatus({}, 0, '888');
    expect(missingAll.status).toBe('closed');
    expect(missingAll.requiresManualReview).toBe(true);
    expect(missingAll.quarantineReason).toBe('MISSING_UPSTREAM_STATUS');
    expect(missingAll.issue?.errorCode).toBe('MISSING_UPSTREAM_STATUS');
  });

  it('hard-rejects deleted upstream records (IsDelete: true) in validateAndNormalizeRestaurantRecord', () => {
    const outcome = validateAndNormalizeRestaurantRecord(
      {
        recordIndex: 0,
        payload: {
          RestaurantID: 9999,
          Name: 'Deleted Restaurant',
          Address: '123 Test',
          IsActive: true,
          IsDelete: true,
        },
      },
      { batchId: 'batch_del_test', source: 'foody_shopeefood' },
    );

    expect(outcome.candidate).toBeNull();
    expect(outcome.errors.some((e) => e.errorCode === 'DELETED_UPSTREAM_RECORD')).toBe(true);
  });

  it('quarantines records with missing all status fields in offline dry-run plannedInserts', () => {
    const raw = JSON.stringify([
      {
        RestaurantID: 5001,
        Name: 'Quán Thiếu Status',
        Address: '50 Pasteur, Q1',
        Latitude: 10.77,
        Longtitude: 106.7,
        AvgRating: 8.2,
      },
    ]);
    const res = runOfflineDryRun(raw, 'missing_status_test', 'batch_missing_status');
    expect(res.validRestaurants).toBe(1);
    expect(res.activeImportableCount).toBe(0);
    expect(res.quarantinedCount).toBe(1);
    expect(res.plannedInserts).toBe(0);
    expect(res.plannedSkips).toBe(1);
  });

  it('excludes quarantined/inactive records from plannedInserts, counts raw missing fields, and computes cross-source duplicates accurately', () => {
    const raw = JSON.stringify([
      {
        RestaurantID: 1001,
        Name: 'Phở A',
        Address: '10 Lê Lợi',
        Latitude: 10.77,
        Longtitude: 106.7,
        AvgRating: 8.5,
        PriceMin: 50000,
        PriceMax: 80000,
        IsActive: true,
        _provenance: { source: 'foody' },
      },
      {
        RestaurantID: 1002,
        Name: 'Quán B Quarantine',
        Address: '20 Nguyễn Huệ',
        Latitude: 10.77,
        Longtitude: 106.7,
        AvgRating: 8.0,
        IsActive: false,
        RestaurantStatus: 2,
        _provenance: { source: 'foody' },
      },
      {
        RestaurantID: 2001,
        Name: 'Phở A',
        Address: '10 Lê Lợi',
        Latitude: 10.77,
        Longtitude: 106.7,
        AvgRating: 8.4,
        IsActive: true,
        _provenance: { source: 'shopeefood' },
      },
      {
        RestaurantID: 3001,
        Name: '',
        Address: '',
        _provenance: { source: 'foody' },
      },
    ]);

    const res = runOfflineDryRun(raw, 'combined_test', 'batch_combined');
    expect(res.rawRecordCount).toBe(4);
    expect(res.validRestaurants).toBe(3);
    expect(res.rejectedCount).toBe(1);
    expect(res.activeImportableCount).toBe(2);
    expect(res.quarantinedCount).toBe(1);
    expect(res.plannedInserts).toBe(2);
    expect(res.plannedSkips).toBe(1);
    expect(res.missingNames).toBe(1);
    expect(res.missingAddresses).toBe(1);
    expect(res.missingCoordinates).toBe(1);
    expect(res.crossSourcePossibleDuplicates).toBe(1);
    expect(res.bySource.foody.rawRecords).toBe(3);
    expect(res.bySource.shopeefood.rawRecords).toBe(1);
  });
});
