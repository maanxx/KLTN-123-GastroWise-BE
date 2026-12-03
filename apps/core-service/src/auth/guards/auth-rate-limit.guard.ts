import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { normalizeEmail } from '@shared/utils/email.util';

export const AUTH_RATE_LIMIT_KEY = 'auth_rate_limit';

export interface AuthRateLimitOptions {
  limit: number;
  windowMs: number;
  keyByEmail?: boolean;
  keyByUserId?: boolean;
}

export const AuthRateLimit = (options: AuthRateLimitOptions) =>
  SetMetadata(AUTH_RATE_LIMIT_KEY, options);

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

/**
 * In-memory per-IP and per-account/user rate limiter for Core Service auth endpoints.
 * Limitation: in-memory state is per-instance; multi-instance horizontal scaling
 * requires a shared store (e.g., Redis) for globally synchronized counters.
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, RateLimitBucket>();

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly nowFn: () => number = () => Date.now(),
  ) {}

  resetStore(): void {
    this.buckets.clear();
  }

  canActivate(context: ExecutionContext): boolean {
    const options = this.reflector.getAllAndOverride<AuthRateLimitOptions>(
      AUTH_RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!options) {
      return true;
    }

    const http = context.switchToHttp();
    const req = http.getRequest<{
      ip?: string;
      method?: string;
      route?: { path?: string };
      originalUrl?: string;
      headers?: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
      body?: { email?: unknown };
      user?: { sub?: string; userId?: string };
    }>();
    const res = http.getResponse<{
      setHeader?: (name: string, value: string) => void;
    }>();

    const now = this.nowFn();
    this.pruneExpired(now);

    const routeId = `${req?.method || 'POST'}:${req?.route?.path || req?.originalUrl || context.getHandler().name}`;
    const keys = this.buildKeys(routeId, req, options);

    // Check all keys first so a blocked key fails before incrementing other keys
    let maxResetAt = 0;
    for (const key of keys) {
      const existing = this.buckets.get(key);
      if (
        existing &&
        existing.resetAt > now &&
        existing.count >= options.limit
      ) {
        maxResetAt = Math.max(maxResetAt, existing.resetAt);
      }
    }

    if (maxResetAt > 0) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((maxResetAt - now) / 1000),
      );
      res?.setHeader?.('Retry-After', String(retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many authentication requests. Please try again later.',
          retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    for (const key of keys) {
      const existing = this.buckets.get(key);
      if (!existing || existing.resetAt <= now) {
        this.buckets.set(key, {
          count: 1,
          resetAt: now + options.windowMs,
        });
      } else {
        existing.count += 1;
      }
    }

    return true;
  }

  private buildKeys(
    routeId: string,
    req: {
      ip?: string;
      headers?: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
      body?: { email?: unknown };
      user?: { sub?: string; userId?: string };
    },
    options: AuthRateLimitOptions,
  ): string[] {
    const rawForwarded = req?.headers?.['x-forwarded-for'];
    const forwardedIp = Array.isArray(rawForwarded)
      ? rawForwarded[0]
      : typeof rawForwarded === 'string'
        ? rawForwarded.split(',')[0]
        : '';
    const clientIp = (
      req?.ip ||
      forwardedIp ||
      req?.socket?.remoteAddress ||
      'unknown'
    ).trim();

    const keys = [`${routeId}:ip:${clientIp}`];

    if (
      options.keyByEmail &&
      typeof req?.body?.email === 'string' &&
      req.body.email.trim()
    ) {
      keys.push(`${routeId}:acct:${normalizeEmail(req.body.email)}`);
    }

    if (options.keyByUserId) {
      const uid = req?.user?.sub || req?.user?.userId;
      if (uid) {
        keys.push(`${routeId}:uid:${uid}`);
      }
    }

    return keys;
  }

  private pruneExpired(now: number): void {
    if (this.buckets.size < 500) {
      return;
    }
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }
}
