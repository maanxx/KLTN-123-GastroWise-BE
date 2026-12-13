import type { Server } from 'node:http';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import {
  AUTH_RATE_LIMIT_KEY,
  AuthRateLimitGuard,
} from './guards/auth-rate-limit.guard';

/**
 * [Q161] Login, OTP and 2FA limiters behind the Render proxy chain, over real
 * HTTP (Express + supertest). The supertest TCP peer is 127.0.0.1, which
 * stands in for Render's local proxy; X-Forwarded-For carries the rest of the
 * measured chain: <client-sent...>, <client>, <Cloudflare>, <Render 10.x>.
 * AuthService is a stub: only the guards are under test.
 */

const CLIENT = '203.0.113.7';
const OTHER_CLIENT = '192.0.2.44';
const RENDER_TAIL = '172.71.124.44, 10.26.252.59';
const viaRender = (client: string, spoof?: string) =>
  `${spoof ? `${spoof}, ` : ''}${client}, ${RENDER_TAIL}`;
const WINDOW_15_MIN = 15 * 60 * 1000;
const LIMIT_MESSAGE =
  'Too many authentication requests. Please try again later.';

interface LimitedRoute {
  name: string;
  path: string;
  limit: number;
  keyBy: 'email' | 'user';
  ok: number;
  body: (n: number) => Record<string, string>;
}

const email = (n: number) => `q161-${n}@gastrowise.test`;
const PASSWORD = 'not-a-real-password';

const ROUTES: LimitedRoute[] = [
  {
    name: 'login',
    path: '/api/v1/auth/login',
    limit: 10,
    keyBy: 'email',
    ok: 200,
    body: (n) => ({ email: email(n), password: PASSWORD }),
  },
  {
    name: 'register',
    path: '/api/v1/auth/register',
    limit: 5,
    keyBy: 'email',
    ok: 201,
    body: (n) => ({ email: email(n), password: PASSWORD, username: `u${n}` }),
  },
  {
    name: 'forgot-password (sends the OTP)',
    path: '/api/v1/auth/forgot-password',
    limit: 5,
    keyBy: 'email',
    ok: 200,
    body: (n) => ({ email: email(n) }),
  },
  {
    name: 'reset-password (checks the OTP)',
    path: '/api/v1/auth/reset-password',
    limit: 5,
    keyBy: 'email',
    ok: 200,
    body: (n) => ({ email: email(n), otp: '123456', newPassword: PASSWORD }),
  },
  {
    name: '2fa/reset-password',
    path: '/api/v1/auth/2fa/reset-password',
    limit: 5,
    keyBy: 'email',
    ok: 200,
    body: (n) => ({
      email: email(n),
      totpCode: '123456',
      newPassword: PASSWORD,
    }),
  },
  {
    name: '2fa/generate',
    path: '/api/v1/auth/2fa/generate',
    limit: 10,
    keyBy: 'user',
    ok: 200,
    body: () => ({}),
  },
  {
    name: '2fa/enable',
    path: '/api/v1/auth/2fa/enable',
    limit: 5,
    keyBy: 'user',
    ok: 200,
    body: () => ({ code: '123456' }),
  },
];

/** Signed-in user taken from a test header; JWT itself is not under test. */
class TestJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: { sub: string; email: string };
    }>();
    const sub = req.headers['x-test-user'];
    if (!sub) return false;
    req.user = { sub, email: 'user@gastrowise.test' };
    return true;
  }
}

const authServiceStub = {
  register: jest.fn(() => Promise.resolve({})),
  login: jest.fn(() => Promise.resolve({})),
  forgotPassword: jest.fn(() => Promise.resolve({})),
  resetPassword: jest.fn(() => Promise.resolve({})),
  resetPasswordWith2FA: jest.fn(() => Promise.resolve({})),
  generate2FA: jest.fn(() => Promise.resolve({})),
  enable2FA: jest.fn(() => Promise.resolve({})),
};

const ENV_KEYS = ['CORE_TRUST_PROXY', 'RENDER'] as const;
type TrustEnv = Partial<Record<(typeof ENV_KEYS)[number], string>>;

/** The guard reads process.env when Nest creates it; restored right after. */
async function createApp(env: TrustEnv): Promise<INestApplication> {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of ENV_KEYS) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authServiceStub },
        AuthRateLimitGuard,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(new TestJwtGuard())
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    // Same global setup as apps/core-service/src/main.ts.
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.init();
    return app;
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function send(
  app: INestApplication,
  route: LimitedRoute,
  n: number,
  forwardedFor?: string,
) {
  let req = request(app.getHttpServer() as Server)
    .post(route.path)
    .send(route.body(n));
  if (route.keyBy === 'user') req = req.set('x-test-user', `user-${n}`);
  if (forwardedFor) req = req.set('X-Forwarded-For', forwardedFor);
  return req;
}

describe('[Q161][HTTP] auth limiters behind the Render chain', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close();
  });

  it('limits on AuthController are unchanged', () => {
    const limitOf = (method: keyof AuthController): unknown =>
      Reflect.getMetadata(
        AUTH_RATE_LIMIT_KEY,
        AuthController.prototype[method],
      );
    const byEmail = (limit: number) => ({
      limit,
      windowMs: WINDOW_15_MIN,
      keyByEmail: true,
    });
    const byUser = (limit: number) => ({
      limit,
      windowMs: WINDOW_15_MIN,
      keyByUserId: true,
    });
    expect(limitOf('register')).toEqual(byEmail(5));
    expect(limitOf('login')).toEqual(byEmail(10));
    expect(limitOf('forgotPassword')).toEqual(byEmail(5));
    expect(limitOf('resetPassword')).toEqual(byEmail(5));
    expect(limitOf('resetPasswordWith2FA')).toEqual(byEmail(5));
    expect(limitOf('generate2FA')).toEqual(byUser(10));
    expect(limitOf('enable2FA')).toEqual(byUser(5));
  });

  describe.each(ROUTES)('render mode: POST $name', (route) => {
    beforeEach(async () => {
      app = await createApp({ CORE_TRUST_PROXY: 'render' });
    });

    it(`one client rotating a spoofed X-Forwarded-For prefix still gets 429 after ${route.limit}`, async () => {
      for (let n = 0; n < route.limit; n += 1) {
        await send(
          app,
          route,
          n,
          viaRender(CLIENT, `198.51.100.${n + 1}`),
        ).expect(route.ok);
      }
      const res = await send(
        app,
        route,
        route.limit,
        viaRender(CLIENT, '198.51.100.250'),
      ).expect(429);
      expect(res.headers['retry-after']).toMatch(/^\d+$/);
      expect(res.body).toMatchObject({ message: LIMIT_MESSAGE });
    });

    it('another real client keeps its own bucket', async () => {
      for (let n = 0; n <= route.limit; n += 1) {
        await send(app, route, n, viaRender(CLIENT));
      }
      await send(app, route, 999, viaRender(CLIENT)).expect(429);
      await send(app, route, 1000, viaRender(OTHER_CLIENT)).expect(route.ok);
    });

    it(`the per-${route.keyBy} limit still holds across real clients`, async () => {
      for (let i = 0; i < route.limit; i += 1) {
        await send(app, route, 7, viaRender(`192.0.2.${i + 1}`)).expect(
          route.ok,
        );
      }
      await send(app, route, 7, viaRender('192.0.2.200')).expect(429);
    });
  });

  it('RENDER=true alone selects render mode', async () => {
    app = await createApp({ RENDER: 'true' });
    const login = ROUTES[0];
    for (let n = 0; n < login.limit; n += 1) {
      await send(app, login, n, viaRender(CLIENT)).expect(200);
    }
    await send(app, login, 50, viaRender(CLIENT)).expect(429);
    await send(app, login, 51, viaRender(OTHER_CLIENT)).expect(200);
  });

  it.each([
    ['not on Render (default)', {}],
    [
      'CORE_TRUST_PROXY=none on Render',
      { CORE_TRUST_PROXY: 'none', RENDER: 'true' },
    ],
    [
      'unsupported CORE_TRUST_PROXY=true',
      { CORE_TRUST_PROXY: 'true', RENDER: 'true' },
    ],
  ] as Array<[string, TrustEnv]>)(
    '%s: X-Forwarded-For is ignored, every request keys on the TCP peer',
    async (_label, env) => {
      app = await createApp(env);
      const login = ROUTES[0];
      for (let n = 0; n < login.limit; n += 1) {
        await send(app, login, n, viaRender(`192.0.2.${n + 1}`)).expect(200);
      }
      await send(app, login, 50, viaRender(OTHER_CLIENT)).expect(429);
      await send(app, login, 51).expect(429);
    },
  );
});
