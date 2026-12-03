import {
  normalizeCluster01ReviewBatch,
  normalizeCluster01ReviewRecord,
  RestaurantLinkTarget,
} from './cluster01-review.normalizer';

describe('Cluster01 Review Normalizer & Cross-Collection Integrity (M10.2.7)', () => {
  const restaurantLinks: RestaurantLinkTarget[] = [
    {
      legacyMongoId: '6a7d8da3c8148b897824b112',
      externalSource: 'foody_shopeefood',
      externalSourceId: '283796',
      slug: 'thanh-dat-hu-tiu-nam-vang-co-bac',
      status: 'closed',
      requiresManualReview: true,
    },
  ];

  const linkMap = new Map<string, RestaurantLinkTarget>(
    restaurantLinks.map((r) => [r.legacyMongoId, r]),
  );

  const sampleFoodyReview: Record<string, unknown> = {
    _id: { $oid: '6b0000000000000000000001' },
    restaurantId: { $oid: '6a7d8da3c8148b897824b112' },
    userId: 'foody_user_123',
    userName: 'An',
    rating: 8.4,
    comment: '  Nước dùng đậm đà, phục vụ nhanh  ',
    images: ['https://down-vn.img.susercontent.com/rev1.jpg'],
    likes: 3,
    createdAt: { $date: '2026-11-23T08:00:00.000Z' },
    updatedAt: { $date: '2026-11-23T08:00:00.000Z' },
  };

  it('normalizes external Foody reviews into dedicated external_reviews without inventing native userIds', () => {
    const res = normalizeCluster01ReviewRecord(
      sampleFoodyReview,
      0,
      linkMap,
      'batch_rev_1',
    );
    expect(res.classification).toBe('WARNING'); // linked restaurant is quarantined
    expect(res.isOrphan).toBe(false);
    expect(res.candidate).not.toBeNull();

    const c = res.candidate!;
    expect(c.targetCollection).toBe('external_reviews');
    expect(c.originType).toBe('external_foody');
    expect(c.externalSource).toBe('foody_shopeefood');
    expect(c.restaurantExternalSourceId).toBe('283796');
    expect(c.nativeUserId).toBeNull();
    expect(c.ratingScale).toBe('10_point');
    expect(c.rawRating).toBe(8.4);
    expect(c.normalizedRating5).toBe(4.2);
    expect(c.comment).toBe('Nước dùng đậm đà, phục vụ nhanh');
    expect(c.status).toBe('quarantined');
    expect(c.requiresManualReview).toBe(true);
    expect(c.quarantineReason).toBe('LINKED_RESTAURANT_QUARANTINED');
  });

  it('routes legacy native-shaped reviews without userId to external_reviews with warning', () => {
    const res = normalizeCluster01ReviewRecord(
      {
        _id: { $oid: '6b0000000000000000000002' },
        restaurantId: { $oid: '6a7d8da3c8148b897824b112' },
        diemReview: 5,
        noiDung: 'Quán ngon',
        status: 'active',
        aiSentimentLabel: 'neutral',
        aiSentimentScore: 0.75,
        images: [],
        likes: 0,
      },
      0,
      linkMap,
      'batch_rev_2',
    );
    expect(res.classification).toBe('WARNING');
    expect(res.candidate?.originType).toBe('legacy_native_unverified_user');
    expect(res.candidate?.ratingScale).toBe('5_point');
    expect(res.candidate?.normalizedRating5).toBe(5);
    expect(
      res.warnings.some(
        (w) => w.errorCode === 'LEGACY_NATIVE_REVIEW_UNVERIFIED_USER',
      ),
    ).toBe(true);
  });

  it('rejects orphan reviews and out-of-range ratings without silently dropping them', () => {
    const orphan = normalizeCluster01ReviewRecord(
      {
        ...sampleFoodyReview,
        restaurantId: { $oid: 'ffffffffffffffffffffffff' },
      },
      0,
      linkMap,
      'batch_err',
    );
    expect(orphan.isOrphan).toBe(true);
    expect(orphan.classification).toBe('REJECTED');
    expect(orphan.candidate).toBeNull();
    expect(
      orphan.errors.some((e) => e.errorCode === 'ORPHAN_RESTAURANT_REFERENCE'),
    ).toBe(true);

    const badRating = normalizeCluster01ReviewRecord(
      { ...sampleFoodyReview, rating: 15 },
      1,
      linkMap,
      'batch_err',
    );
    expect(badRating.classification).toBe('REJECTED');
    expect(badRating.errors.some((e) => e.errorCode === 'INVALID_RATING')).toBe(
      true,
    );
  });

  it('detects duplicate reviews and multiple reviews from same external user', () => {
    const batch = normalizeCluster01ReviewBatch(
      [
        sampleFoodyReview,
        {
          ...sampleFoodyReview,
          _id: { $oid: '6b0000000000000000000003' },
        },
        {
          ...sampleFoodyReview,
          _id: { $oid: '6b0000000000000000000004' },
          comment: 'Lần 2 quay lại vẫn ngon',
        },
      ],
      restaurantLinks,
      { batchId: 'batch_dup' },
    );

    expect(batch.summary.totalExtracted).toBe(3);
    expect(batch.summary.duplicateReviewCount).toBe(1);
    expect(batch.summary.rejectedCount).toBe(1);
    expect(batch.summary.sameUserMultipleReviewCount).toBe(1);
    expect(batch.summary.warningCount).toBe(2);
    expect(batch.summary.linkedToRestaurantsCount).toBe(3);
    expect(batch.summary.orphanCount).toBe(0);
  });

  it('handles empty collections and is strictly idempotent across repeated runs', () => {
    const emptyBatch = normalizeCluster01ReviewBatch([], restaurantLinks);
    expect(emptyBatch.summary.totalExtracted).toBe(0);
    expect(emptyBatch.normalizedReviews).toEqual([]);

    const run1 = normalizeCluster01ReviewBatch(
      [sampleFoodyReview],
      restaurantLinks,
      { batchId: 'batch_idem' },
    );
    const run2 = normalizeCluster01ReviewBatch(
      [sampleFoodyReview],
      restaurantLinks,
      { batchId: 'batch_idem' },
    );
    expect(run1).toEqual(run2);
  });
});
