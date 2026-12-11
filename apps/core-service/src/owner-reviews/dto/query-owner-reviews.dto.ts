import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Query of GET /admin/owner/reviews. There is deliberately no ownerId field:
 * the owner is always the authenticated account (unknown keys are stripped
 * by the global ValidationPipe).
 */
export class QueryOwnerReviewsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(['all', 'active', 'hidden', 'pending'])
  status?: 'all' | 'active' | 'hidden' | 'pending';

  @IsOptional()
  @IsMongoId()
  restaurantId?: string;
}
