import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import {
  ForbiddenException,
  INestApplication,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthRateLimitGuard } from './guards/auth-rate-limit.guard';
import { UsersService } from '../users/users.service';

// Real bcrypt, with compare wrapped so the tests can count calls.
jest.mock('bcrypt', () => {
  const actual = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  return {
    ...actual,
    compare: jest.fn((data: string, hash: string) =>
      actual.compare(data, hash),
    ),
  };
});

/**
 * [Q96] Login must not reveal whether an email is registered: an unknown
 * email, a passwordless (Google-only) account and a wrong password answer the
 * same 401 body, and each runs one real bcrypt comparison. Uses real bcrypt.
 */

// Generated per run: no password literal in the repository.
const PASSWORD = `pw-${randomBytes(9).toString('hex')}`;
const WRONG = `${PASSWORD}-wrong`;
const JWT_SECRET = randomBytes(32).toString('hex');

interface StoredUser {
  _id: Types.ObjectId;
  email: string;
  username: string;
  role: string;
  status: string;
  password?: string;
  hashedRefreshToken?: string | null;
}

function createUsers() {
  const byEmail = new Map<string, StoredUser>();
  const service = {
    // Same contract as UsersService.findOneByEmail: unknown email -> 404 that
    // names the email (this is what used to reach the client).
    findOneByEmail: jest.fn((email: string) => {
      const user = byEmail.get(email);
      if (!user) {
        return Promise.reject(
          new NotFoundException(`User with email ${email} not found`),
        );
      }
      return Promise.resolve({ ...user });
    }),
    findOne: jest.fn((id: string) =>
      Promise.resolve(
        [...byEmail.values()].find((u) => String(u._id) === String(id)) ?? null,
      ),
    ),
    updateRefreshToken: jest.fn((id: string, hash: string | null) => {
      const user = [...byEmail.values()].find(
        (u) => String(u._id) === String(id),
      );
      if (user) user.hashedRefreshToken = hash;
      return Promise.resolve();
    }),
  };
  const add = (key: string, extra: Partial<StoredUser> = {}) => {
    const user: StoredUser = {
      _id: new Types.ObjectId(),
      email: `${key}@q96.gastrowise.test`,
      username: key,
      role: 'user',
      status: 'active',
      ...extra,
    };
    byEmail.set(user.email, user);
    return user;
  };
  return { service, add };
}

function config() {
  return new ConfigService({ JWT_SECRET, JWT_REFRESH_SECRET: JWT_SECRET });
}

describe('AuthService.login: no email enumeration (Q96)', () => {
  let service: AuthService;
  let users: ReturnType<typeof createUsers>;
  let active: StoredUser;

  beforeAll(async () => {
    users = createUsers();
    const hash = await bcrypt.hash(PASSWORD, 10);
    active = users.add('active', { password: hash });
    users.add('google', {}); // Google sign-in only: no password
    users.add('banned', { password: hash, status: 'banned' });
    const jwt = new JwtService({});
    service = new AuthService(users.service as never, jwt, config());
  });

  const failure = async (email: string, password: string) => {
    try {
      await service.login({ email, password });
    } catch (err) {
      return err as Error;
    }
    throw new Error('login unexpectedly succeeded');
  };

  it('valid credentials return tokens and a sanitized user', async () => {
    const res = await service.login({
      email: active.email,
      password: PASSWORD,
    });
    expect(res.accessToken).toEqual(expect.any(String));
    expect(res.refreshToken).toEqual(expect.any(String));
    expect(res.user).toMatchObject({ email: active.email });
    expect(res.user).not.toHaveProperty('password');
    expect(res.user).not.toHaveProperty('hashedRefreshToken');
  });

  it('valid login still issues a refresh token that rotates', async () => {
    const res = await service.login({
      email: active.email,
      password: PASSWORD,
    });
    const next = await service.refresh(String(active._id), res.refreshToken);
    expect(next.accessToken).toEqual(expect.any(String));
  });

  it('unknown email and wrong password give the same 401 response', async () => {
    const unknown = await failure('nobody@q96.gastrowise.test', PASSWORD);
    const wrong = await failure(active.email, WRONG);

    expect(unknown).toBeInstanceOf(UnauthorizedException);
    expect(wrong).toBeInstanceOf(UnauthorizedException);
    const a = (unknown as UnauthorizedException).getResponse();
    const b = (wrong as UnauthorizedException).getResponse();
    expect(a).toEqual(b);
    expect(a).toEqual({
      statusCode: 401,
      message: 'Invalid credentials',
      error: 'Unauthorized',
    });
    expect(JSON.stringify(a)).not.toContain('nobody@');
  });

  it('a passwordless (Google-only) account gives the same 401, not a 500', async () => {
    const err = await failure('google@q96.gastrowise.test', PASSWORD);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect((err as UnauthorizedException).getResponse()).toEqual(
      (
        (await failure(active.email, WRONG)) as UnauthorizedException
      ).getResponse(),
    );
  });

  it('an unknown email still runs one bcrypt comparison (no timing shortcut)', async () => {
    const compare = bcrypt.compare as unknown as jest.Mock;
    compare.mockClear();
    await failure('nobody-else@q96.gastrowise.test', PASSWORD);
    await failure('google@q96.gastrowise.test', PASSWORD);
    expect(compare).toHaveBeenCalledTimes(2);
    for (const [, hash] of compare.mock.calls as [string, string][]) {
      expect(hash).toMatch(/^\$2[aby]\$10\$/); // same cost as stored passwords
    }
    // The throw-away hash is computed once and reused.
    const calls = compare.mock.calls as [string, string][];
    expect(calls[0][1]).toBe(calls[1][1]);
  });

  it('account state is only revealed to a caller with the right password', async () => {
    const wrong = await failure('banned@q96.gastrowise.test', WRONG);
    expect(wrong).toBeInstanceOf(UnauthorizedException);
    const right = await failure('banned@q96.gastrowise.test', PASSWORD);
    expect(right).toBeInstanceOf(ForbiddenException);
  });

  it('a database failure is not disguised as bad credentials', async () => {
    users.service.findOneByEmail.mockImplementationOnce(() =>
      Promise.reject(new Error('mongo down')),
    );
    await expect(
      service.login({ email: active.email, password: PASSWORD }),
    ).rejects.toThrow('mongo down');
  });

  it('normalizes the email before the lookup', async () => {
    const res = await service.login({
      email: '  ACTIVE@Q96.gastrowise.test ',
      password: PASSWORD,
    });
    expect(res.user).toMatchObject({ email: active.email });
  });
});

type ExpressHandler = (req: IncomingMessage, res: ServerResponse) => void;
interface HttpResult {
  status: number;
  body: Record<string, unknown> | null;
}

/** Drives the Nest/Express handler in-process, without opening a port. */
function dispatchHttp(
  expressApp: ExpressHandler,
  method: string,
  url: string,
  body?: unknown,
): Promise<HttpResult> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1' };
  let payload: Buffer | null = null;
  if (body !== undefined) {
    payload = Buffer.from(JSON.stringify(body), 'utf8');
    req.headers['content-type'] = 'application/json';
    req.headers['content-length'] = String(payload.length);
  }
  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const keep = (chunk: unknown) => {
    if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
      chunks.push(Buffer.from(chunk));
    }
  };
  const origWrite = res.write.bind(res) as (...args: unknown[]) => boolean;
  const origEnd = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
  return new Promise((resolve, reject) => {
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      keep(chunk);
      return origWrite(chunk, ...rest);
    }) as typeof res.write;
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      keep(chunk);
      const out = origEnd(chunk, ...rest);
      const raw = Buffer.concat(chunks).toString('utf8');
      const sep = raw.indexOf('\r\n\r\n');
      const text =
        sep >= 0 && raw.startsWith('HTTP/') ? raw.slice(sep + 4) : raw;
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = { raw: text };
      }
      socket.destroy();
      resolve({ status: res.statusCode, body: parsed });
      return out;
    }) as typeof res.end;
    res.on('error', reject);
    expressApp(req, res);
    if (payload) req.push(payload);
    req.push(null);
  });
}

describe('[HTTP] POST /api/v1/auth/login: no email enumeration (Q96)', () => {
  let app: INestApplication;
  let http: ExpressHandler;
  let users: ReturnType<typeof createUsers>;
  let active: StoredUser;
  const login = (email: string, password: string) =>
    dispatchHttp(http, 'POST', '/api/v1/auth/login', { email, password });

  beforeAll(async () => {
    users = createUsers();
    active = users.add('http-active', {
      password: await bcrypt.hash(PASSWORD, 10),
    });
    users.add('http-google', {});
    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({})],
      controllers: [AuthController],
      providers: [
        AuthService,
        AuthRateLimitGuard,
        { provide: UsersService, useValue: users.service },
        { provide: ConfigService, useValue: config() },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.setGlobalPrefix('api/v1');
    await app.init();
    http = app.getHttpAdapter().getInstance() as ExpressHandler;
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => app.get(AuthRateLimitGuard).resetStore());

  it('unknown email, wrong password and passwordless account: identical 401 bodies', async () => {
    const unknown = await login('nobody@q96.gastrowise.test', PASSWORD);
    const wrong = await login(active.email, WRONG);
    const google = await login('http-google@q96.gastrowise.test', PASSWORD);

    for (const r of [unknown, wrong, google]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({
        statusCode: 401,
        message: 'Invalid credentials',
        error: 'Unauthorized',
      });
    }
    expect(JSON.stringify(unknown.body)).not.toMatch(/not found|nobody@/i);
  });

  it('valid credentials -> 200 with tokens', async () => {
    const r = await login(active.email, PASSWORD);
    expect(r.status).toBe(200);
    expect(typeof r.body?.accessToken).toBe('string');
    expect(typeof r.body?.refreshToken).toBe('string');
    expect(r.body?.user).not.toHaveProperty('password');
  });

  it('the login limiter answers unknown and known emails the same way', async () => {
    const statuses = async (email: string) => {
      app.get(AuthRateLimitGuard).resetStore();
      const out: number[] = [];
      for (let i = 0; i < 11; i++) out.push((await login(email, WRONG)).status);
      return out;
    };
    const known = await statuses(active.email);
    const unknown = await statuses('nobody@q96.gastrowise.test');
    expect(unknown).toEqual(known);
    expect(known[10]).toBe(429);
  });
});
