import {
  normalizeCluster01RestaurantBatch,
  normalizeCluster01RestaurantRecord,
} from './cluster01-restaurant.normalizer';

describe('Cluster01 Restaurant Normalizer (M10.2.4)', () => {
  const validLegacyRecord: Record<string, unknown> = {
    _id: { $oid: '6a7d8da3c8148b897824b112' },
    restaurantId: '283796',
    tenQuan: '  Thành Đạt - Hủ Tíu Nam Vang - Cô Bắc  ',
    diaChi: '34 Cô Bắc, P. Cầu Ông Lãnh',
    khuVuc: 'Cầu Ông Lãnh',
    quan: 'Quận 1',
    thanhPho: 'TP. HCM',
    lat: 10.7656472,
    lon: 106.6956664,
    location: { type: 'Point', coordinates: [106.6956664, 10.7656472] },
    diemTrungBinh: 6.44,
    reviewsCount: 135,
    giaMin: 35000,
    giaMax: 50000,
    priceRange: '35.000đ - 50.000đ',
    cuisines: ['Món Việt', 'món việt'],
    tags: 'ĐỒ ĂN, Món Việt',
    openingTime: '00:01 - 04:30',
    avatarUrl: 'https://down-vn.img.susercontent.com/sample.jpg',
    urlGoc: '/ho-chi-minh/thanh-dat-hu-tiu-nam-vang-co-bac',
    slug: 'thanh-dat-hu-tiu-nam-vang-co-bac',
    contactPhone: '0904500560,',
    updatedAt: { $date: '2026-11-23T07:56:30.718Z' },
  };

  it('maps legacy fields to current Core Restaurant schema and fails closed on missing status', () => {
    const res = normalizeCluster01RestaurantRecord(
      validLegacyRecord,
      0,
      'batch_test',
    );
    expect(res.classification).toBe('WARNING'); // missing upstream status triggers fail-closed warning
    expect(res.errors).toHaveLength(0);
    expect(res.candidate).not.toBeNull();

    const c = res.candidate!;
    expect(c.externalSource).toBe('foody_shopeefood');
    expect(c.externalSourceId).toBe('283796');
    expect(c.tenQuan).toBe('Thành Đạt - Hủ Tíu Nam Vang - Cô Bắc');
    expect(c.diaChi).toBe('34 Cô Bắc, P. Cầu Ông Lãnh, Quận 1, TP. HCM');
    expect(c.cityId).toBe('hcmc');
    expect(c.location).toEqual({
      type: 'Point',
      coordinates: [106.6956664, 10.7656472],
    });
    expect(c.giaCa).toBe('35.000đ - 50.000đ');
    expect(c.gioMoCua).toBe('00:01 - 04:30');
    expect(c.tags).toBe('Món Việt, ĐỒ ĂN');
    expect(c.urlGoc).toBe(
      'https://www.foody.vn/ho-chi-minh/thanh-dat-hu-tiu-nam-vang-co-bac',
    );
    expect(c.contactPhone).toBe('0904500560');
    expect(c.status).toBe('closed');
    expect(c.requiresManualReview).toBe(true);
    expect(c.quarantineReason).toBe('MISSING_UPSTREAM_STATUS');
    expect(c.isVerified).toBe(false);
    expect(c.isFeatured).toBe(false);
  });

  it('preserves Vietnamese diacritics and normalizes to NFC', () => {
    const nfdName = 'Phở Bò Gia Truyền'.normalize('NFD');
    const res = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, tenQuan: nfdName },
      0,
      'batch_vn',
    );
    expect(res.candidate?.tenQuan).toBe('Phở Bò Gia Truyền'.normalize('NFC'));
  });

  it('rejects missing required fields (restaurantId or tenQuan)', () => {
    const missingId = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, restaurantId: '' },
      0,
      'batch_err',
    );
    expect(missingId.classification).toBe('REJECTED');
    expect(missingId.candidate).toBeNull();
    expect(
      missingId.errors.some((e) => e.errorCode === 'MISSING_EXTERNAL_ID'),
    ).toBe(true);

    const missingName = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, tenQuan: '   ' },
      1,
      'batch_err',
    );
    expect(missingName.classification).toBe('REJECTED');
    expect(missingName.candidate).toBeNull();
    expect(missingName.errors.some((e) => e.errorCode === 'MISSING_NAME')).toBe(
      true,
    );
  });

  it('detects duplicate restaurantId within the same batch', () => {
    const batch = normalizeCluster01RestaurantBatch(
      [validLegacyRecord, { ...validLegacyRecord }],
      { batchId: 'batch_dup' },
    );
    expect(batch.summary.totalExtracted).toBe(2);
    expect(batch.summary.duplicateCount).toBe(1);
    expect(batch.summary.rejectedCount).toBe(1);
    expect(batch.validations[1].classification).toBe('REJECTED');
    expect(
      batch.validations[1].errors.some(
        (e) => e.errorCode === 'DUPLICATE_EXTERNAL_ID',
      ),
    ).toBe(true);
  });

  it('validates coordinates and sets invalid/[0,0]/missing coordinates to location: null', () => {
    const zeroCoords = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, lat: 0, lon: 0 },
      0,
      'batch_geo',
    );
    expect(zeroCoords.candidate?.location).toBeNull();
    expect(zeroCoords.candidate?.coordsValid).toBe(false);
    expect(
      zeroCoords.warnings.some((w) => w.errorCode === 'INVALID_COORDINATES'),
    ).toBe(true);

    const outOfRange = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, lat: 95, lon: 200 },
      1,
      'batch_geo',
    );
    expect(outOfRange.candidate?.location).toBeNull();
    expect(
      outOfRange.warnings.some((w) => w.errorCode === 'INVALID_COORDINATES'),
    ).toBe(true);
  });

  it('validates prices without fabricating missing 0/0 or negative/inverted ranges', () => {
    const zeroPrice = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, giaMin: 0, giaMax: 0, priceRange: '' },
      0,
      'batch_price',
    );
    expect(zeroPrice.candidate?.giaCa).toBe('');
    expect(
      zeroPrice.warnings.some((w) => w.errorCode === 'MISSING_PRICE'),
    ).toBe(true);

    const invertedPrice = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, giaMin: 100000, giaMax: 50000, priceRange: '' },
      1,
      'batch_price',
    );
    expect(invertedPrice.candidate?.giaCa).toBe('');
    expect(
      invertedPrice.warnings.some((w) => w.errorCode === 'INVALID_PRICE_RANGE'),
    ).toBe(true);
  });

  it('converts 10-point Foody rating to 5-point scale, separates foodyReviewsCount, and rejects out-of-range ratings', () => {
    const rated = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, diemTrungBinh: 6.44, reviewsCount: 135 },
      0,
      'batch_rating',
    );
    expect(rated.candidate?.rawRating).toBe(6.44);
    expect(rated.candidate?.ratingScale).toBe('10_point');
    expect(rated.candidate?.diemTrungBinh).toBe(3.2);
    expect(rated.candidate?._ratingNormalized).toBe(true);
    expect(rated.candidate?.importedRating).toBe(3.2);
    expect(rated.candidate?.importedRawRating).toBe(6.44);
    expect(rated.candidate?.ratingSource).toBe('imported');
    expect(rated.candidate?.foodyReviewsCount).toBe(135);
    expect(rated.candidate?.reviewsCount).toBe(0);

    const unrated = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, diemTrungBinh: 0, reviewsCount: 0 },
      1,
      'batch_rating',
    );
    expect(unrated.candidate?.diemTrungBinh).toBe(0);
    expect(unrated.candidate?.ratingSource).toBe('none');

    const badRating = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, diemTrungBinh: 12.5 },
      2,
      'batch_rating',
    );
    expect(badRating.classification).toBe('REJECTED');
    expect(badRating.errors.some((e) => e.errorCode === 'INVALID_RATING')).toBe(
      true,
    );
  });

  it('flags missing or malformed opening hours without inventing schedules', () => {
    const emptyHours = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, openingTime: '' },
      0,
      'batch_hours',
    );
    expect(emptyHours.candidate?.gioMoCua).toBe('');
    expect(
      emptyHours.warnings.some((w) => w.errorCode === 'MISSING_OPENING_HOURS'),
    ).toBe(true);

    const invalidHours = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, openingTime: '25:99 - 99:00' },
      1,
      'batch_hours',
    );
    expect(invalidHours.candidate?.gioMoCua).toBe('');
    expect(
      invalidHours.warnings.some(
        (w) => w.errorCode === 'INVALID_OPENING_HOURS',
      ),
    ).toBe(true);
  });

  it('fails closed on unknown restaurant status and rejects malformed URLs', () => {
    const unknownStatus = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, status: 'mystery_state' },
      0,
      'batch_status',
    );
    expect(unknownStatus.candidate?.status).toBe('closed');
    expect(unknownStatus.candidate?.requiresManualReview).toBe(true);
    expect(unknownStatus.candidate?.quarantineReason).toBe(
      'UNKNOWN_UPSTREAM_STATUS',
    );

    const badUrl = normalizeCluster01RestaurantRecord(
      { ...validLegacyRecord, urlGoc: 'not a url' },
      1,
      'batch_status',
    );
    expect(badUrl.classification).toBe('REJECTED');
    expect(badUrl.errors.some((e) => e.errorCode === 'MALFORMED_URL')).toBe(
      true,
    );
  });

  it('is strictly idempotent across repeated normalization runs', () => {
    const run1 = normalizeCluster01RestaurantBatch([validLegacyRecord], {
      batchId: 'batch_idem',
    });
    const run2 = normalizeCluster01RestaurantBatch([validLegacyRecord], {
      batchId: 'batch_idem',
    });
    expect(run1).toEqual(run2);
  });
});
