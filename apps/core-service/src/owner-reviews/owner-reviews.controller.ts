import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { OwnerReviewsService } from './owner-reviews.service';
import { QueryOwnerReviewsDto } from './dto/query-owner-reviews.dto';
import { UpdateOwnerReviewDto } from './dto/update-owner-review.dto';

/** Shape set on req.user by JwtStrategy.validate. */
interface AuthenticatedRequest {
  user?: { userId?: string; sub?: string; role?: string };
}

/**
 * Restaurant owners: read reviews of their own restaurants and pin/feature
 * them. Owner role only (admin/super_admin use the existing review APIs).
 */
@Controller('admin/owner/reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('owner')
export class OwnerReviewsController {
  constructor(private readonly ownerReviewsService: OwnerReviewsService) {}

  private actorId(req: AuthenticatedRequest): string | undefined {
    return req.user?.userId || req.user?.sub;
  }

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: QueryOwnerReviewsDto) {
    return this.ownerReviewsService.listReviews(this.actorId(req), query);
  }

  /**
   * The body is declared as a plain object so the global (stripping) pipe
   * leaves it untouched; this pipe then rejects every non-allowed key.
   */
  @Patch(':id')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        expectedType: UpdateOwnerReviewDto,
      }),
    )
    body: Record<string, unknown>,
  ) {
    return this.ownerReviewsService.updateReview(
      this.actorId(req),
      id,
      body as UpdateOwnerReviewDto,
    );
  }
}
