// src/auth/auth.module.ts
import { Logger, Module, OnModuleInit } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { AvatarController } from './avatar.controller';
import { AvatarStorageService } from './avatar-storage.service';
import { UsersModule } from '../users/users.module';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { JwtStrategy } from './jwt.strategy';
import { GoogleStrategy } from './google.strategy';
import { RolesGuard } from './roles.guard';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import { resolveTrustProxySetting, TRUST_PROXY_ENV } from './guards/client-ip';
import { parseAuthEncryptionKeyRing } from './auth-crypto.util';

@Module({
  imports: [
    UsersModule,
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET'),
        signOptions: { expiresIn: '15m' },
      }),
    }),
  ],
  controllers: [AuthController, AvatarController],
  providers: [
    AuthService,
    AvatarStorageService,
    JwtStrategy,
    GoogleStrategy,
    RolesGuard,
    AuthRateLimitGuard,
  ],
  exports: [AuthService, JwtStrategy, RolesGuard, JwtModule, PassportModule],
})
export class AuthModule implements OnModuleInit {
  private readonly logger = new Logger(AuthModule.name);

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    parseAuthEncryptionKeyRing(
      this.configService.get<string>('AUTH_ENCRYPTION_KEY'),
      this.configService.get<string>('AUTH_ENCRYPTION_PREVIOUS_KEYS'),
    );

    // Same process.env the rate-limit guards read (Q161).
    const trustProxy = resolveTrustProxySetting(process.env);
    if (trustProxy.invalid) {
      this.logger.warn(
        `${TRUST_PROXY_ENV} is not one of render, none, false: rate limits use the TCP peer as the client IP.`,
      );
    } else {
      this.logger.log(
        `Rate limit client IP: trust proxy mode "${trustProxy.mode}" (${trustProxy.reason}).`,
      );
    }

    if (
      this.configService.get<string>('NODE_ENV') === 'production' &&
      !this.configService.get<string>('REDIS_URL')
    ) {
      this.logger.warn(
        'AuthRateLimitGuard is using per-process in-memory counters; configure a shared store (e.g. Redis) before scaling Core Service across multiple instances.',
      );
    }
  }
}
