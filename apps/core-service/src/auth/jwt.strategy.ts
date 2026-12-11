// src/auth/jwt.strategy.ts
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';
import { effectivePermissions } from '@shared/rbac';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService,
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

    const user = await this.usersService.findOne(payload.sub).catch(() => null);
    if (!user) {
      throw new UnauthorizedException(
        'Account does not exist or is unauthorized',
      );
    }
    if (user.status !== 'active') {
      throw new UnauthorizedException('Account is banned or inactive');
    }

    const userId = user._id ? user._id.toString() : payload.sub;
    return {
      userId,
      sub: userId,
      email: user.email || payload.email,
      role: user.role || payload.role || 'user',
      // Loaded from the database on every request, so a revoked permission
      // stops working on the next call (no token refresh needed).
      permissions: effectivePermissions(user.role, (user as any).permissions),
      status: user.status,
    };
  }
}
