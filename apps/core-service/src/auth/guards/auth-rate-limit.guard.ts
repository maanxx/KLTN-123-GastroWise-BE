import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { normalizeEmail } from '@shared/utils/email.util';
import {
  describeClientIpChain,
  resolveClientIp,
  resolveTrustProxySetting,
} from './client-ip';
import type { TrustProxyMode } from './client-ip';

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
 *
 * The client IP comes from ./client-ip (Q161): the TCP peer, or on Render the
 * address Render's edge vouches for. A client-sent X-Forwarded-For is never
 * used as the key.
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly logger = new Logger(AuthRateLimitGuard.name);
  private readonly trustProxyMode: TrustProxyMode;
  private chainLogged = false;

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly nowFn: () => number = () => Date.now(),
    @Optional() trustProxyMode?: TrustProxyMode,
  ) {
    this.trustProxyMode =
      trustProxyMode ?? resolveTrustProxySetting(process.env).mode;
  }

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
    const clientIp = this.clientIp(req);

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

  /**
   * The TCP peer is `req.socket.remoteAddress`; `req.ip` only stands in when
   * there is no socket (unit-test doubles). Express `trust proxy` is off, so
   * the two are the same address on a real request.
   */
  private clientIp(req: {
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string };
  }): string {
    const result = resolveClientIp(
      req?.socket?.remoteAddress ?? req?.ip,
      req?.headers?.['x-forwarded-for'],
      this.trustProxyMode,
    );
    if (this.trustProxyMode === 'render' && !this.chainLogged) {
      // Once per guard instance, so the Render chain can be checked in the
      // logs after a deploy. Address kinds only, never an address.
      this.chainLogged = true;
      this.logger.log(
        `Client IP chain (trust proxy: render): ${describeClientIpChain(result)}`,
      );
    }
    return result.ip;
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
