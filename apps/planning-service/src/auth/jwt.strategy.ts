import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { CoreApiClient } from '../acl/core-api.client';
import { effectivePermissions } from '@shared/rbac';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly coreApiClient: CoreApiClient,
  ) {
    const secret = configService.get<string>('JWT_SECRET');

    if (!secret) {
      throw new Error(
        'Missing mandatory security configuration: JWT_SECRET must be set in environment variables',
      );
    }

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
      issuer: 'gastrowise-auth',
      audience: 'gastrowise-api',
    });
  }

  async validate(payload: { sub?: string; email?: string; role?: string }) {
    if (!payload || !payload.sub) {
      throw new UnauthorizedException('Token payload is invalid');
    }

    const authStatus = await this.coreApiClient
      .getUserAuthStatus(payload.sub)
      .catch(() => null);
    if (!authStatus || authStatus.status !== 'active') {
      throw new UnauthorizedException(
        'Account is banned, inactive, or unauthorized',
      );
    }

    return {
      userId: payload.sub,
      sub: payload.sub,
      email: payload.email,
      role: authStatus.role || payload.role || 'user',
      // [RBAC] Synced from Core auth-status on every request; the role from
      // Core (not the token) decides whether the list is effective.
      permissions: effectivePermissions(
        authStatus.role || payload.role,
        authStatus.permissions,
      ),
      status: authStatus.status,
    };
  }
}
