import { runRestaurantIngestionPipeline } from '@shared/ingestion';
import { adaptCluster01CandidateToOutcome } from './import-cluster01-local';

describe('Cluster01 Local Import Adapter & Quarantine Persistence (M10.2.5)', () => {
  it('adapts pre-normalized Cluster01 candidate and preserves quarantine & rating metadata through pipeline dry-run', async () => {
    const sampleNormalized = [
      {
        recordIndex: 0,
        externalSource: 'foody_shopeefood',
        externalSourceId: '283796',
        tenQuan: 'Thành Đạt - Hủ Tíu Nam Vang - Cô Bắc',
        diaChi: '34 Cô Bắc, P. Cầu Ông Lãnh, Quận 1, TP. HCM',
        cityId: 'hcmc',
        lat: 10.7656472,
        lon: 106.6956664,
        location: { type: 'Point', coordinates: [106.6956664, 10.7656472] },
        coordsValid: true,
        diemTrungBinh: 3.2,
        rawRating: 6.44,
        ratingScale: '10_point',
        _ratingNormalized: true,
        importedRating: 3.2,
        importedRawRating: 6.44,
        importedRatingScale: '10_point',
        ratingSource: 'imported',
        foodyReviewsCount: 135,
        reviewsCount: 0,
        giaCa: '35.000đ - 50.000đ',
        gioMoCua: '00:01 - 04:30',
        tags: 'Món Việt, ĐỒ ĂN',
        avatarUrl: 'https://down-vn.img.susercontent.com/sample.jpg',
        urlGoc:
          'https://www.foody.vn/ho-chi-minh/thanh-dat-hu-tiu-nam-vang-co-bac',
        slug: 'thanh-dat-hu-tiu-nam-vang-co-bac',
        contactPhone: '0904500560',
        status: 'closed',
        requiresManualReview: true,
        quarantineReason: 'MISSING_UPSTREAM_STATUS',
        isVerified: false,
        isFeatured: false,
        ingestionBatchId: 'cluster01_gastrowise_restaurants_20261203',
      },
    ];

    const validationsByIndex = new Map([
      [
        0,
        {
          recordIndex: 0,
          externalSourceId: '283796',
          classification: 'WARNING' as const,
          errors: [],
          warnings: [
            {
              recordIndex: 0,
              field: 'IsActive/RestaurantStatus/status',
              errorCode: 'MISSING_UPSTREAM_STATUS',
              reason: 'Missing upstream status; quarantined fail-closed.',
              severity: 'warning' as const,
              sourceId: '283796',
            },
          ],
        },
      ],
    ]);

    const fakeDb = {
      collection: () => ({
        findOne: () => Promise.resolve(null),
        find: () => ({
          limit: () => ({
            toArray: () => Promise.resolve([]),
          }),
          toArray: () => Promise.resolve([]),
        }),
      }),
    } as unknown as Parameters<typeof runRestaurantIngestionPipeline>[0];

    const summary = await runRestaurantIngestionPipeline(fakeDb, {
      rawContent: JSON.stringify(sampleNormalized),
      format: 'json',
      source: 'foody_shopeefood',
      batchId: 'cluster01-test-dry-run',
      mode: 'dry-run',
      targetDb: 'gastro_core_test',
      targetUriRedacted: 'mongodb://mongo-test:27017/gastro_core_test',
      normalizeRecord: (parsed, resolvedBatchId) =>
        adaptCluster01CandidateToOutcome(
          parsed,
          resolvedBatchId,
          validationsByIndex,
        ),
    });

    expect(summary.plannedInserts).toBe(1);
    expect(summary.metrics.valid_record_count).toBe(1);
    expect(summary.metrics.rejected_count).toBe(0);
    expect(summary.warnings).toHaveLength(1);
    expect(summary.warnings[0].errorCode).toBe('MISSING_UPSTREAM_STATUS');
  });
});
