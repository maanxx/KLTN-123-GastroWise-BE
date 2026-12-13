import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  PayloadTooLargeException,
  PipeTransform,
} from '@nestjs/common';
import {
  AuthRateLimitGuard,
  AuthRateLimitOptions,
} from '../auth/guards/auth-rate-limit.guard';

/** Same id format as the AI Nutrition API (`ID_PATTERN` in router.py). */
export const NUTRITION_ID_PATTERN = /^[a-z0-9_]{1,64}$/;

/**
 * A valid portion body is about 40 bytes; 1 KiB leaves room for whitespace
 * while refusing anything that carries more than the three allowed keys.
 */
export const NUTRITION_MAX_BODY_BYTES = 1024;

/** Per client IP and route, with the existing Core in-memory limiter. */
export const NUTRITION_READ_RATE_LIMIT: AuthRateLimitOptions = {
  limit: 60,
  windowMs: 60 * 1000,
};
export const NUTRITION_PORTION_RATE_LIMIT: AuthRateLimitOptions = {
  limit: 30,
  windowMs: 60 * 1000,
};

/** Validates `:dishKey` / `:ingredientId` before anything is sent upstream. */
@Injectable()
export class NutritionIdPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (typeof value !== 'string' || !NUTRITION_ID_PATTERN.test(value)) {
      throw new BadRequestException(
        'Mã món ăn hoặc nguyên liệu không hợp lệ (chỉ gồm a-z, 0-9, _; tối đa 64 ký tự)',
      );
    }
    return value;
  }
}

/** `include_reference_values`: absent = false; only "true" / "false" accepted. */
@Injectable()
export class ReferenceValuesFlagPipe
  implements PipeTransform<unknown, boolean>
{
  transform(value: unknown): boolean {
    if (value === undefined) return false;
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new BadRequestException(
      'include_reference_values chỉ nhận giá trị true hoặc false',
    );
  }
}

interface RequestWithBody {
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

/**
 * Rejects portion requests above NUTRITION_MAX_BODY_BYTES with 413.
 * Uses the declared Content-Length, or the parsed body size when the
 * request is chunked.
 */
@Injectable()
export class NutritionBodyLimitGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RequestWithBody>();
    const declared = req.headers?.['content-length'];
    const declaredBytes =
      typeof declared === 'string' && declared.trim() !== ''
        ? Number(declared)
        : NaN;
    const bytes = Number.isFinite(declaredBytes)
      ? declaredBytes
      : Buffer.byteLength(JSON.stringify(req.body ?? {}) ?? '', 'utf8');
    if (bytes > NUTRITION_MAX_BODY_BYTES) {
      throw new PayloadTooLargeException(
        `Yêu cầu dinh dưỡng vượt quá ${NUTRITION_MAX_BODY_BYTES} byte`,
      );
    }
    return true;
  }
}

/**
 * The existing Core rate limiter (AuthRateLimitGuard, per IP and route),
 * reused as is; only the 429 message names nutrition instead of auth.
 * Limits come from @AuthRateLimit on each route.
 */
@Injectable()
export class NutritionRateLimitGuard extends AuthRateLimitGuard {
  canActivate(context: ExecutionContext): boolean {
    try {
      return super.canActivate(context);
    } catch (error) {
      if (
        error instanceof HttpException &&
        error.getStatus() === (HttpStatus.TOO_MANY_REQUESTS as number)
      ) {
        const original = error.getResponse() as { retryAfterSeconds?: number };
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message:
              'Bạn gửi quá nhiều yêu cầu tra cứu dinh dưỡng. Vui lòng thử lại sau.',
            retryAfterSeconds: original?.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw error;
    }
  }
}
