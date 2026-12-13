import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AUTH_RATE_LIMIT_KEY,
  AuthRateLimitGuard,
  AuthRateLimitOptions,
} from './auth-rate-limit.guard';
import {
  classifyAddress,
  CLOUDFLARE_IPV4_RANGES,
  CLOUDFLARE_IPV6_RANGES,
  describeClientIpChain,
  normalizeIp,
  resolveClientIp,
  resolveTrustProxySetting,
} from './client-ip';

/**
 * [Q161] Client IP behind Render. Chains below follow the shape measured on
 * Render web services (docs/CORE-TRUST-PROXY.md):
 *   X-Forwarded-For: <client-sent...>, <client>, <Cloudflare edge>, <Render 10.x>
 *   TCP peer: 127.0.0.1 / ::1 (local proxy), or 10.x when there is none.
 * Client addresses use the documentation ranges (RFC 5737 / RFC 3849).
 */

const CLIENT = '203.0.113.7';
const OTHER_CLIENT = '192.0.2.44';
const CF_EDGE = '172.71.124.44';
const RENDER_HOP = '10.26.252.59';
const RENDER_TAIL = `${CF_EDGE}, ${RENDER_HOP}`;

describe('[Q161] resolveTrustProxySetting', () => {
  it.each([
    [{}, 'none', false],
    [{ RENDER: 'true' }, 'render', false],
    [{ RENDER: 'false' }, 'none', false],
    [{ RENDER: '1' }, 'none', false],
    [{ CORE_TRUST_PROXY: 'render' }, 'render', false],
    [{ CORE_TRUST_PROXY: ' Render ' }, 'render', false],
    [{ CORE_TRUST_PROXY: 'none', RENDER: 'true' }, 'none', false],
    [{ CORE_TRUST_PROXY: 'false', RENDER: 'true' }, 'none', false],
    [{ CORE_TRUST_PROXY: '', RENDER: 'true' }, 'render', false],
    // Values Express would accept, which trust too much: refused.
    [{ CORE_TRUST_PROXY: 'true', RENDER: 'true' }, 'none', true],
    [{ CORE_TRUST_PROXY: '1' }, 'none', true],
    [{ CORE_TRUST_PROXY: '3', RENDER: 'true' }, 'none', true],
    [{ CORE_TRUST_PROXY: 'loopback' }, 'none', true],
  ])('%j -> %s (invalid=%s)', (env, mode, invalid) => {
    const setting = resolveTrustProxySetting(env);
    expect(setting.mode).toBe(mode);
    expect(setting.invalid).toBe(invalid);
  });
});

describe('[Q161] normalizeIp / classifyAddress', () => {
  it('normalizes IPv4-mapped IPv6 and IPv6 case; rejects ports, brackets, names', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp(' ::FFFF:10.1.2.3 ')).toBe('10.1.2.3');
    expect(normalizeIp('2001:DB8::7')).toBe('2001:db8::7');
    expect(normalizeIp('1.2.3.4:443')).toBeUndefined();
    expect(normalizeIp('[::1]')).toBeUndefined();
    expect(normalizeIp('unknown')).toBeUndefined();
    expect(normalizeIp(undefined)).toBeUndefined();
    expect(normalizeIp(42)).toBeUndefined();
  });

  it.each([
    ['127.0.0.1', 'loopback'],
    ['::1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    [RENDER_HOP, 'private'],
    ['172.16.0.1', 'private'],
    ['192.168.1.1', 'private'],
    ['fd00::1', 'private'],
    [CF_EDGE, 'cloudflare'],
    ['162.158.79.68', 'cloudflare'],
    ['2a06:98c0:3600::103', 'cloudflare'],
    ['172.32.0.1', 'public'],
    [CLIENT, 'public'],
    ['2001:db8::7', 'public'],
    ['not-an-ip', 'invalid'],
  ])('%s is %s', (address, kind) => {
    expect(classifyAddress(address)).toBe(kind);
  });

  it('every Cloudflare range is a valid CIDR and classifies as cloudflare', () => {
    for (const range of [
      ...CLOUDFLARE_IPV4_RANGES,
      ...CLOUDFLARE_IPV6_RANGES,
    ]) {
      const [network] = range.split('/');
      expect(classifyAddress(network)).toBe('cloudflare');
    }
  });
});

describe('[Q161] resolveClientIp, mode render', () => {
  const render = (peer: unknown, xff?: unknown) =>
    resolveClientIp(peer, xff, 'render').ip;

  it('free tier chain (local proxy peer): the client Cloudflare saw', () => {
    expect(render('127.0.0.1', `${CLIENT}, ${RENDER_TAIL}`)).toBe(CLIENT);
    expect(render('::1', `${CLIENT}, ${RENDER_TAIL}`)).toBe(CLIENT);
    expect(render('::ffff:127.0.0.1', `${CLIENT}, ${RENDER_TAIL}`)).toBe(
      CLIENT,
    );
  });

  it('no local proxy (peer is the Render hop): same client', () => {
    expect(render(RENDER_HOP, `${CLIENT}, ${CF_EDGE}`)).toBe(CLIENT);
  });

  it('no Cloudflare hop: the first public address is the client', () => {
    expect(render(RENDER_HOP, `198.51.100.1, ${CLIENT}`)).toBe(CLIENT);
  });

  it('a client-sent X-Forwarded-For prefix is never read', () => {
    for (const spoof of [
      '198.51.100.1',
      '10.0.0.1',
      '127.0.0.1',
      '172.71.1.1',
      '10.0.0.1, 127.0.0.1, 172.71.1.1',
      'unknown',
      ', ,',
    ]) {
      expect(render('127.0.0.1', `${spoof}, ${CLIENT}, ${RENDER_TAIL}`)).toBe(
        CLIENT,
      );
    }
  });

  it('random spoofed prefixes never change the result', () => {
    let seed = 161;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % 256;
    };
    const pool = ['10', '127', '172', '162', '192', '203', '1'];
    for (let i = 0; i < 300; i += 1) {
      const prefix = Array.from(
        { length: 1 + (i % 4) },
        () => `${pool[next() % pool.length]}.${next()}.${next()}.${next()}`,
      ).join(', ');
      expect(render('127.0.0.1', `${prefix}, ${CLIENT}, ${RENDER_TAIL}`)).toBe(
        CLIENT,
      );
    }
  });

  it('only one Cloudflare hop is trusted (a Workers request keeps its own IP)', () => {
    const worker = '2a06:98c0:3600::103';
    expect(render('127.0.0.1', `198.51.100.1, ${worker}, ${RENDER_TAIL}`)).toBe(
      worker,
    );
    expect(
      render('127.0.0.1', `198.51.100.1, 162.158.1.1, ${RENDER_TAIL}`),
    ).toBe('162.158.1.1');
  });

  it('no private address is trusted after the Cloudflare hop', () => {
    expect(render('127.0.0.1', `198.51.100.1, 10.9.9.9, ${RENDER_TAIL}`)).toBe(
      '10.9.9.9',
    );
  });

  it('a public TCP peer is the client; X-Forwarded-For is ignored', () => {
    expect(render(CLIENT, '198.51.100.1, 10.0.0.1')).toBe(CLIENT);
  });

  it('Cloudflare as TCP peer: the address it appended is the client', () => {
    expect(render(CF_EDGE, `198.51.100.1, ${CLIENT}`)).toBe(CLIENT);
  });

  it('IPv6 clients, lowercased', () => {
    expect(
      render('127.0.0.1', `2001:DB8::7, 2606:4700::1, ${RENDER_HOP}`),
    ).toBe('2001:db8::7');
  });

  it('a trusted hop with nothing usable behind it is kept (never a client-written value)', () => {
    expect(render('127.0.0.1')).toBe('127.0.0.1');
    expect(render(RENDER_HOP, '')).toBe(RENDER_HOP);
    expect(render('127.0.0.1', `not-an-ip, ${RENDER_HOP}`)).toBe(RENDER_HOP);
    expect(render('127.0.0.1', `198.51.100.1, unknown, ${RENDER_TAIL}`)).toBe(
      CF_EDGE,
    );
    expect(render('127.0.0.1', `${CLIENT}:443, ${RENDER_TAIL}`)).toBe(CF_EDGE);
  });

  it('tolerates spacing, empty entries and a repeated header', () => {
    expect(
      render('127.0.0.1', ` ${CLIENT} ,, ${CF_EDGE} ,${RENDER_HOP} `),
    ).toBe(CLIENT);
    expect(
      render('127.0.0.1', ['198.51.100.1', `${CLIENT}, ${RENDER_TAIL}`]),
    ).toBe(CLIENT);
  });

  it('a TCP peer that is not an address is used as is, X-Forwarded-For ignored', () => {
    expect(render(undefined, `${CLIENT}, ${RENDER_TAIL}`)).toBe('unknown');
    expect(render('ip-a', `${CLIENT}, ${RENDER_TAIL}`)).toBe('ip-a');
  });

  it('describes the chain without addresses', () => {
    const result = resolveClientIp(
      '127.0.0.1',
      `198.51.100.1, ${CLIENT}, ${RENDER_TAIL}`,
      'render',
    );
    expect(result.clientHop).toBe(3);
    const line = describeClientIpChain(result);
    expect(line).toBe(
      'loopback > private > cloudflare > [public] (+1 further left, ignored)',
    );
    expect(line).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

describe('[Q161] resolveClientIp, mode none', () => {
  it('the TCP peer is the client and X-Forwarded-For is never read', () => {
    const none = (peer: unknown, xff?: unknown) =>
      resolveClientIp(peer, xff, 'none').ip;
    expect(none('::ffff:127.0.0.1', `${CLIENT}, ${RENDER_TAIL}`)).toBe(
      '127.0.0.1',
    );
    expect(none(RENDER_HOP, CLIENT)).toBe(RENDER_HOP);
    expect(none(undefined, CLIENT)).toBe('unknown');
    expect(none('  ', CLIENT)).toBe('unknown');
    expect(none('ip-a', CLIENT)).toBe('ip-a');
  });
});

describe('[Q161] AuthRateLimitGuard client IP', () => {
  const OPTIONS: AuthRateLimitOptions = { limit: 3, windowMs: 60_000 };
  const handler = () => 'probe';
  Reflect.defineMetadata(AUTH_RATE_LIMIT_KEY, OPTIONS, handler);

  const context = (req: Record<string, unknown>): ExecutionContext =>
    ({
      getHandler: () => handler,
      getClass: () => class Probe {},
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          route: { path: '/probe' },
          ...req,
        }),
        getResponse: () => ({ setHeader: () => undefined }),
      }),
    }) as unknown as ExecutionContext;

  const status = (guard: AuthRateLimitGuard, req: Record<string, unknown>) => {
    try {
      guard.canActivate(context(req));
      return 200;
    } catch (error) {
      return (error as HttpException).getStatus();
    }
  };

  const viaRender = (client: string, spoof?: string) => ({
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      'x-forwarded-for': `${spoof ? `${spoof}, ` : ''}${client}, ${RENDER_TAIL}`,
    },
  });

  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });
  afterEach(() => logSpy.mockRestore());

  it('render: rotating a spoofed prefix does not open a new bucket', () => {
    const guard = new AuthRateLimitGuard(new Reflector(), () => 0, 'render');
    const statuses = [
      '198.51.100.1',
      '198.51.100.2',
      '198.51.100.3',
      '9.9.9.9',
    ].map((spoof) => status(guard, viaRender(CLIENT, spoof)));
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('render: two real clients have separate buckets', () => {
    const guard = new AuthRateLimitGuard(new Reflector(), () => 0, 'render');
    for (let i = 0; i < 3; i += 1) {
      expect(status(guard, viaRender(CLIENT))).toBe(200);
    }
    expect(status(guard, viaRender(CLIENT))).toBe(429);
    expect(status(guard, viaRender(OTHER_CLIENT))).toBe(200);
  });

  it('none: X-Forwarded-For never selects the bucket', () => {
    const guard = new AuthRateLimitGuard(new Reflector(), () => 0, 'none');
    const statuses = [CLIENT, OTHER_CLIENT, '198.51.100.1', '198.51.100.2'].map(
      (client) => status(guard, viaRender(client)),
    );
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('no socket and no req.ip: X-Forwarded-For is not a fallback any more', () => {
    // Before Q161 the guard keyed on the first X-Forwarded-For entry here.
    for (const mode of ['none', 'render'] as const) {
      const guard = new AuthRateLimitGuard(new Reflector(), () => 0, mode);
      const statuses = [
        '198.51.100.1',
        '198.51.100.2',
        '198.51.100.3',
        '198.51.100.4',
      ].map((spoof) =>
        status(guard, { headers: { 'x-forwarded-for': spoof } }),
      );
      expect(statuses).toEqual([200, 200, 200, 429]);
    }
  });

  it('the socket address wins over req.ip', () => {
    const guard = new AuthRateLimitGuard(new Reflector(), () => 0, 'none');
    const statuses = ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'].map((ip) =>
      status(guard, { ip, socket: { remoteAddress: '127.0.0.1' } }),
    );
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('mode comes from process.env when not given', () => {
    const saved = {
      RENDER: process.env.RENDER,
      CORE_TRUST_PROXY: process.env.CORE_TRUST_PROXY,
    };
    const restore = (key: keyof typeof saved) => {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    };
    try {
      delete process.env.CORE_TRUST_PROXY;
      process.env.RENDER = 'true';
      const onRender = new AuthRateLimitGuard(new Reflector(), () => 0);
      expect(status(onRender, viaRender(CLIENT))).toBe(200);
      expect(status(onRender, viaRender(OTHER_CLIENT))).toBe(200);
      expect(status(onRender, viaRender(OTHER_CLIENT))).toBe(200);
      expect(status(onRender, viaRender(OTHER_CLIENT))).toBe(200);
      expect(status(onRender, viaRender(CLIENT))).toBe(200); // own bucket

      process.env.CORE_TRUST_PROXY = 'none';
      const killSwitch = new AuthRateLimitGuard(new Reflector(), () => 0);
      const statuses = [
        CLIENT,
        OTHER_CLIENT,
        '198.51.100.1',
        '198.51.100.2',
      ].map((client) => status(killSwitch, viaRender(client)));
      expect(statuses).toEqual([200, 200, 200, 429]);
    } finally {
      restore('RENDER');
      restore('CORE_TRUST_PROXY');
    }
  });

  it('render: logs the chain shape once, without any address', () => {
    const guard = new AuthRateLimitGuard(new Reflector(), () => 0, 'render');
    status(guard, viaRender(CLIENT, '198.51.100.1'));
    status(guard, viaRender(OTHER_CLIENT));
    expect(logSpy).toHaveBeenCalledTimes(1);
    const line = String((logSpy.mock.calls as unknown[][])[0][0]);
    expect(line).toContain(
      'loopback > private > cloudflare > [public] (+1 further left, ignored)',
    );
    expect(line).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('none: logs nothing per request', () => {
    const guard = new AuthRateLimitGuard(new Reflector(), () => 0, 'none');
    status(guard, viaRender(CLIENT));
    expect(logSpy).not.toHaveBeenCalled();
  });
});
