import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { PermissionsGuard, RequirePermissions } from '@shared/rbac';
import { ReviewsService } from './reviews.service';

/**
 * [RBAC] Admin Portal review listing (reviews.read). Separate from the public
 * GET /reviews and GET /reviews/all, which Web/Mobile keep using unchanged.
 * Not available to owners (they have no review moderation scope).
 */
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class AdminReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Roles('admin')
  @RequirePermissions('reviews.read')
  @Get('reviews')
  listReviews(@Query() query: any) {
    return this.reviewsService.getAllReviews(query, { includeNonPublic: true });
  }
}
