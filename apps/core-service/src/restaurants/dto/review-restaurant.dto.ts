import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** [M13.3] Admin decision on a restaurant awaiting review. */
export class ReviewRestaurantDto {
  @IsIn(['approve', 'reject'])
  decision: 'approve' | 'reject';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
