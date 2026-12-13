import {
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';

/**
 * Mirrors `PortionRequest` of the AI Nutrition API (N2b,
 * `app/nutrition/service.py`). Core checks the same rules so invalid input
 * never reaches the AI service; the AI service still checks them again.
 */
export const NUTRITION_PORTION_UNITS = ['grams', 'size', 'count'] as const;
export const NUTRITION_PORTION_SIZES = ['S', 'M', 'L'] as const;
export const NUTRITION_MAX_PORTION_GRAMS = 5000;
export const NUTRITION_MAX_PORTION_COUNT = 50;

export type NutritionPortionUnit = (typeof NUTRITION_PORTION_UNITS)[number];
export type NutritionPortionSize = (typeof NUTRITION_PORTION_SIZES)[number];

/** Body forwarded to the AI service: only these keys, nothing from the client. */
export interface NutritionPortionBody {
  unit: NutritionPortionUnit;
  amount?: number;
  size?: NutritionPortionSize;
}

interface PortionShape {
  unit?: unknown;
  amount?: unknown;
  size?: unknown;
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** Cross-field rules of `PortionRequest`; null when the shape is valid. */
export function portionShapeError(portion: PortionShape): string | null {
  const hasAmount = isPresent(portion.amount);
  const hasSize = isPresent(portion.size);
  switch (portion.unit) {
    case 'grams':
      if (!hasAmount || hasSize) {
        return "unit 'grams' needs amount (grams) and no size";
      }
      if ((portion.amount as number) > NUTRITION_MAX_PORTION_GRAMS) {
        return `amount must be <= ${NUTRITION_MAX_PORTION_GRAMS} grams`;
      }
      return null;
    case 'size':
      if (!hasSize || hasAmount) {
        return "unit 'size' needs size (S, M or L) and no amount";
      }
      return null;
    case 'count':
      if (!hasAmount || hasSize) {
        return "unit 'count' needs amount (number of units) and no size";
      }
      if (
        !Number.isInteger(portion.amount) ||
        (portion.amount as number) > NUTRITION_MAX_PORTION_COUNT
      ) {
        return `count must be a whole number between 1 and ${NUTRITION_MAX_PORTION_COUNT}`;
      }
      return null;
    default:
      // An unknown unit is reported by @IsIn on the field itself.
      return null;
  }
}

@ValidatorConstraint({ name: 'nutritionPortionShape' })
class NutritionPortionShapeConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    return portionShapeError(args.object as PortionShape) === null;
  }

  defaultMessage(args: ValidationArguments): string {
    return portionShapeError(args.object as PortionShape) ?? 'invalid portion';
  }
}

/**
 * Body of POST /nutrition/dishes/:dishKey/portion. Any other key (recipe,
 * grams, license, verification, data_quality, ...) is rejected with 400.
 */
export class NutritionPortionRequestDto {
  @IsIn(NUTRITION_PORTION_UNITS)
  @Validate(NutritionPortionShapeConstraint)
  unit!: NutritionPortionUnit;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  amount?: number | null;

  @IsOptional()
  @IsIn(NUTRITION_PORTION_SIZES)
  size?: NutritionPortionSize | null;
}

/** Builds the exact body sent to the AI service from a validated DTO. */
export function toNutritionPortionBody(
  dto: NutritionPortionRequestDto,
): NutritionPortionBody {
  const body: NutritionPortionBody = { unit: dto.unit };
  if (isPresent(dto.amount)) body.amount = dto.amount as number;
  if (isPresent(dto.size)) body.size = dto.size as NutritionPortionSize;
  return body;
}
