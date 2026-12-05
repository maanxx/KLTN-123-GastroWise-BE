import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { CorrelationIdMiddleware } from '@shared/utils/correlation-id.middleware';
import { resolveCorsAllowedOrigins } from '@shared/utils/cors-origins.util';
import { UPLOADS_ROOT_DIR } from './auth/avatar-upload.util';
import { applyCoreBodyLimits } from './http-body-limit';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  applyCoreBodyLimits(app);
  const port = process.env.CORE_SERVICE_PORT || process.env.PORT || 3001;

  console.log('========================================');
  console.log('🚀 GASTROWISE CORE SERVICE BOOTSTRAP');
  console.log('👉 PORT:', port);
  console.log('👉 AI_SERVICE_URL:', process.env.AI_SERVICE_URL);
  console.log('👉 CORE_DB_NAME:', process.env.CORE_DB_NAME || 'gastro_core');
  console.log('========================================');

  app.use(new CorrelationIdMiddleware().use);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  // Global prefix for API versioning (aligns with Mobile /api/v1 prefix)
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });

  // Static assets for uploaded files (aligned with AVATAR_UPLOAD_DIR)
  app.useStaticAssets(UPLOADS_ROOT_DIR, {
    prefix: '/uploads/',
  });

  const allowedOrigins = resolveCorsAllowedOrigins(process.env);

  app.enableCors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
  });

  await app.listen(port, '0.0.0.0');
  console.log(`🚀 GastroWise Core Service is listening on 0.0.0.0:${port}`);
}

bootstrap();
