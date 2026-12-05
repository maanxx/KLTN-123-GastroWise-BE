import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { applyCoreBodyLimits } from './http-body-limit';

@Controller('echo')
class EchoController {
  @Post()
  echo(@Body() body: { rawContent?: string }) {
    return { length: body.rawContent?.length ?? 0 };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

async function createApp(withLimits: boolean): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(EchoModule, {
    logger: false,
  });
  if (withLimits) applyCoreBodyLimits(app);
  await app.init();
  return app;
}

describe('core-service JSON body limit (M13.3 data-quality preview)', () => {
  const previewSizedBody = { rawContent: 'x'.repeat(2 * 1024 * 1024 - 64) };

  it('rejects a 2 MiB preview payload with the Express default limit (regression guard)', async () => {
    const app = await createApp(false);
    try {
      await request(app.getHttpServer()).post('/echo').send(previewSizedBody).expect(413);
    } finally {
      await app.close();
    }
  });

  it('accepts a payload at the ValidateRestaurantDataQualityDto rawContent ceiling', async () => {
    const app = await createApp(true);
    try {
      const res = await request(app.getHttpServer())
        .post('/echo')
        .send(previewSizedBody)
        .expect(201);
      expect(res.body.length).toBe(previewSizedBody.rawContent.length);
    } finally {
      await app.close();
    }
  });

  it('still rejects payloads above the configured limit', async () => {
    const app = await createApp(true);
    try {
      await request(app.getHttpServer())
        .post('/echo')
        .send({ rawContent: 'x'.repeat(3 * 1024 * 1024 + 1) })
        .expect(413);
    } finally {
      await app.close();
    }
  });
});
