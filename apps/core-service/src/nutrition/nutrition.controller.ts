import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { AuthRateLimit } from '../auth/guards/auth-rate-limit.guard';
import {
  NutritionPortionRequestDto,
  toNutritionPortionBody,
} from './dto/nutrition-portion-request.dto';
import {
  NUTRITION_PORTION_RATE_LIMIT,
  NUTRITION_READ_RATE_LIMIT,
  NutritionBodyLimitGuard,
  NutritionIdPipe,
  NutritionRateLimitGuard,
  ReferenceValuesFlagPipe,
} from './nutrition-request.guards';
import { NutritionPayload, NutritionService } from './nutrition.service';

/**
 * AI Nutrition (N3a): text-only proxy to the AI Nutrition API (N2b).
 * Open to guests (no JWT), rate limited per IP. The AI internal key is
 * added server-side and never accepted from or returned to the client.
 * Image analysis is not part of N3a (decision Q160).
 */
@Controller('nutrition')
@UseGuards(NutritionRateLimitGuard)
export class NutritionController {
  constructor(private readonly nutritionService: NutritionService) {}

  @Get('dishes')
  @AuthRateLimit(NUTRITION_READ_RATE_LIMIT)
  listDishes(): Promise<NutritionPayload> {
    return this.nutritionService.listDishes();
  }

  @Get('dishes/:dishKey')
  @AuthRateLimit(NUTRITION_READ_RATE_LIMIT)
  getDish(
    @Param('dishKey', NutritionIdPipe) dishKey: string,
    @Query('include_reference_values', ReferenceValuesFlagPipe)
    includeReferenceValues: unknown,
  ): Promise<NutritionPayload> {
    return this.nutritionService.getDish(
      dishKey,
      includeReferenceValues as boolean,
    );
  }

  /**
   * The body is declared as a plain object so the global (stripping) pipe
   * leaves it untouched; this pipe then rejects every non-allowed key.
   */
  @Post('dishes/:dishKey/portion')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(NUTRITION_PORTION_RATE_LIMIT)
  @UseGuards(NutritionBodyLimitGuard)
  getPortion(
    @Param('dishKey', NutritionIdPipe) dishKey: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        expectedType: NutritionPortionRequestDto,
      }),
    )
    body: Record<string, unknown>,
  ): Promise<NutritionPayload> {
    return this.nutritionService.getPortion(
      dishKey,
      toNutritionPortionBody(body as unknown as NutritionPortionRequestDto),
    );
  }

  @Get('ingredients/:ingredientId')
  @AuthRateLimit(NUTRITION_READ_RATE_LIMIT)
  getIngredient(
    @Param('ingredientId', NutritionIdPipe) ingredientId: string,
  ): Promise<NutritionPayload> {
    return this.nutritionService.getIngredient(ingredientId);
  }
}
