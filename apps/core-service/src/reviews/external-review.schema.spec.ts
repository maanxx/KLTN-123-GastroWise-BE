import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import {
  ExternalReview,
  ExternalReviewSchema,
} from './schemas/external-review.schema';

describe('ExternalReview Mongoose Schema (M10.2.8)', () => {
  const ExternalReviewModel = mongoose.model<ExternalReview>(
    'ExternalReviewSchemaTest',
    ExternalReviewSchema,
  );

  it('uses dedicated external_reviews collection separate from native reviews', () => {
    expect(ExternalReviewSchema.get('collection')).toBe('external_reviews');
  });

  it('defines deterministic unique index on (externalSource, externalSourceReviewId)', () => {
    const indexes = ExternalReviewSchema.indexes();
    const uniqueIdx = indexes.find(
      ([fields, opts]) =>
        fields.externalSource === 1 &&
        fields.externalSourceReviewId === 1 &&
        opts?.unique === true,
    );
    expect(uniqueIdx).toBeDefined();
  });

  it('defaults to quarantined status, requiresManualReview=true, and nativeUserId=null', () => {
    const doc = new ExternalReviewModel({
      externalSource: 'foody_shopeefood',
      externalSourceReviewId: '6b0000000000000000000001',
      originType: 'external_foody',
      restaurantExternalSource: 'foody_shopeefood',
      restaurantExternalSourceId: '283796',
      legacyExternalUserHash: createHash('sha256')
        .update('foody_user_123')
        .digest('hex'),
      rawRating: 8.4,
      ratingScale: '10_point',
      normalizedRating5: 4.2,
      comment: 'Nước dùng đậm đà',
      quarantineReason: 'LINKED_RESTAURANT_QUARANTINED',
      ingestionBatchId: 'cluster01_reviews_20261203',
    });

    expect(doc.status).toBe('quarantined');
    expect(doc.requiresManualReview).toBe(true);
    expect(doc.nativeUserId).toBeNull();
    expect(doc.validateSync()).toBeUndefined();
  });

  it('rejects out-of-range ratings or invalid ratingScale', () => {
    const invalid = new ExternalReviewModel({
      externalSource: 'foody_shopeefood',
      externalSourceReviewId: '6b0000000000000000000002',
      originType: 'external_foody',
      restaurantExternalSource: 'foody_shopeefood',
      restaurantExternalSourceId: '283796',
      rawRating: 12,
      ratingScale: '10_point',
      normalizedRating5: 6,
      ingestionBatchId: 'cluster01_reviews_20261203',
    });

    const err = invalid.validateSync();
    expect(err).toBeDefined();
    expect(err?.errors.rawRating).toBeDefined();
    expect(err?.errors.normalizedRating5).toBeDefined();
  });
});
