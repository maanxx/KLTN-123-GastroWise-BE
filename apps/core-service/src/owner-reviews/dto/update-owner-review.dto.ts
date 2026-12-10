import {
  IsBoolean,
  IsDateString,
  IsOptional,
  ValidateIf,
} from 'class-validator';

/**
 * Body of PATCH /admin/owner/reviews/:id. Owners may only pin/unpin and
 * feature/unfeature reviews of their own restaurants; any other key
 * (status, noiDung, diemReview, restaurantId, ...) is rejected with 400.
 */
export class UpdateOwnerReviewDto {
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString()
  pinnedAt?: string | null;
}
