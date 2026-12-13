import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import {
  NUTRITION_AI_CONFIG,
  resolveNutritionAiConfig,
} from './nutrition-ai.config';
import { NutritionController } from './nutrition.controller';
import { NutritionService } from './nutrition.service';

@Module({
  imports: [HttpModule],
  controllers: [NutritionController],
  providers: [
    NutritionService,
    {
      provide: NUTRITION_AI_CONFIG,
      useFactory: () => resolveNutritionAiConfig(process.env),
    },
  ],
})
export class NutritionModule {}
