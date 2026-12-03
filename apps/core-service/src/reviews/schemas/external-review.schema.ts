import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { HydratedDocument } from 'mongoose';

export type ExternalReviewDocument = HydratedDocument<ExternalReview>;

@Schema({ collection: 'external_reviews', timestamps: true })
export class ExternalReview {
  @Prop({ required: true })
  externalSource: string;

  @Prop({ required: true })
  externalSourceReviewId: string;

  @Prop({
    required: true,
    enum: ['external_foody', 'legacy_native_unverified_user'],
  })
  originType: 'external_foody' | 'legacy_native_unverified_user';

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Restaurant',
    required: false,
  })
  restaurantId?: mongoose.Types.ObjectId;

  @Prop({ required: true })
  restaurantExternalSource: string;

  @Prop({ required: true })
  restaurantExternalSourceId: string;

  @Prop({ required: false })
  restaurantSlug?: string;

  // Never invent native GastroWise user ObjectIds for external reviews.
  @Prop({ type: mongoose.Schema.Types.ObjectId, default: null })
  nativeUserId?: null;

  // Data-minimized SHA-256 hash of legacy external reviewer identifier (never raw PII).
  @Prop({ required: false })
  legacyExternalUserHash?: string;

  @Prop({ required: true, min: 0, max: 10 })
  rawRating: number;

  @Prop({ required: true, enum: ['10_point', '5_point'] })
  ratingScale: '10_point' | '5_point';

  @Prop({ required: true, min: 0, max: 5 })
  normalizedRating5: number;

  @Prop({ default: '' })
  comment: string;

  @Prop({ type: [String], default: [] })
  images: string[];

  @Prop({ default: 0, min: 0 })
  likes: number;

  @Prop({ required: false })
  aiSentimentLabel?: string;

  @Prop({ required: false })
  aiSentimentScore?: number;

  // Fail-closed quarantine: external reviews are never publicly active by default.
  @Prop({
    required: true,
    default: 'quarantined',
    enum: ['quarantined', 'approved', 'hidden'],
  })
  status: 'quarantined' | 'approved' | 'hidden';

  @Prop({ required: true, default: true })
  requiresManualReview: boolean;

  @Prop({ required: false })
  quarantineReason?: string;

  @Prop({ required: true })
  ingestionBatchId: string;

  @Prop({ required: false })
  sourceCreatedAt?: Date;

  @Prop({ required: false })
  sourceUpdatedAt?: Date;
}

export const ExternalReviewSchema =
  SchemaFactory.createForClass(ExternalReview);

ExternalReviewSchema.index(
  { externalSource: 1, externalSourceReviewId: 1 },
  { unique: true, name: 'uniq_external_review_source_id' },
);
ExternalReviewSchema.index(
  { restaurantExternalSource: 1, restaurantExternalSourceId: 1, status: 1 },
  { name: 'idx_external_review_restaurant_status' },
);
ExternalReviewSchema.index(
  { ingestionBatchId: 1 },
  { name: 'idx_external_review_batch' },
);
