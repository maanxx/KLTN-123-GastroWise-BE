import { BlockList, isIP } from 'node:net';

/**
 * Client IP for the Core rate limiters (Q161).
 *
 * Express `trust proxy` stays at its default (off), so `req.ip` is always the
 * TCP peer. The rate limiter works out the client from the TCP peer and
 * X-Forwarded-For with this module, in one of two modes:
 *
 * - `none`: trust no proxy. The client is the TCP peer and X-Forwarded-For is
 *   ignored. This is the default everywhere except on Render.
 * - `render`: the chain measured on Render web services
 *   (docs/CORE-TRUST-PROXY.md):
 *
 *       client -> Cloudflare edge -> Render proxy (10.x) [-> local proxy (127.0.0.1)] -> Core
 *
 *   Each hop appends the address it received the connection from, so Core
 *   receives
 *
 *       X-Forwarded-For: <anything the client sent>, <client>, <Cloudflare>, <10.x>
 *
 *   Walking from the TCP peer towards the client, loopback and private
 *   addresses (Render's own network) are trusted, then at most one Cloudflare
 *   address. The next address is the client. Entries the client wrote itself
 *   sit further left and are never read.
 *
 * A hop count (`trust proxy` = n) is not used: the number of Render hops
 * differs between setups (the local proxy is not always there), and a count
 * that is one too high reads an address the client wrote.
 */

export type TrustProxyMode = 'none' | 'render';

export const TRUST_PROXY_ENV = 'CORE_TRUST_PROXY';

export interface TrustProxySetting {
  mode: TrustProxyMode;
  /** Why this mode applies; never contains a request address. */
  reason: string;
  /** True when CORE_TRUST_PROXY holds a value this build does not accept. */
  invalid: boolean;
}

/**
 * CORE_TRUST_PROXY: `render` or `none` (`false` is read as `none`).
 * Unset: `render` when Render's own RENDER=true is present, else `none`.
 * Any other value: `none` (trust no proxy) and `invalid: true`.
 */
export function resolveTrustProxySetting(
  env: Record<string, string | undefined>,
): TrustProxySetting {
  const raw = env[TRUST_PROXY_ENV]?.trim().toLowerCase();
  if (!raw) {
    return env.RENDER === 'true'
      ? {
          mode: 'render',
          reason: 'RENDER=true (set by Render)',
          invalid: false,
        }
      : { mode: 'none', reason: 'default, not on Render', invalid: false };
  }
  if (raw === 'render') {
    return {
      mode: 'render',
      reason: `${TRUST_PROXY_ENV}=render`,
      invalid: false,
    };
  }
  if (raw === 'none' || raw === 'false') {
    return {
      mode: 'none',
      reason: `${TRUST_PROXY_ENV}=${raw}`,
      invalid: false,
    };
  }
  return {
    mode: 'none',
    reason: `${TRUST_PROXY_ENV} is not one of render, none, false`,
    invalid: true,
  };
}

export type AddressKind =
  | 'loopback'
  | 'private'
  | 'cloudflare'
  | 'public'
  | 'invalid';

/**
 * Cloudflare's published ranges, https://www.cloudflare.com/ips/
 * (same list as https://api.cloudflare.com/client/v4/ips, checked 2026-12-13).
 * If Cloudflare adds a range and Render's edge connects from it, the client
 * key becomes that edge address: shared by more clients, never spoofable.
 */
export const CLOUDFLARE_IPV4_RANGES: readonly string[] = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

export const CLOUDFLARE_IPV6_RANGES: readonly string[] = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

function blockList(ipv4: readonly string[], ipv6: readonly string[]) {
  const list = new BlockList();
  for (const [ranges, type] of [
    [ipv4, 'ipv4'],
    [ipv6, 'ipv6'],
  ] as const) {
    for (const range of ranges) {
      const [network, prefix] = range.split('/');
      list.addSubnet(network, Number(prefix), type);
    }
  }
  return list;
}

const LOOPBACK = blockList(['127.0.0.0/8'], ['::1/128']);
const PRIVATE = blockList(
  ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
  ['fc00::/7'],
);
const CLOUDFLARE = blockList(CLOUDFLARE_IPV4_RANGES, CLOUDFLARE_IPV6_RANGES);

/**
 * A plain IP address, or undefined. IPv4-mapped IPv6 (`::ffff:1.2.3.4`)
 * becomes `1.2.3.4`; IPv6 is lowercased. Ports, brackets and names are not
 * addresses.
 */
export function normalizeIp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  const candidate = mapped ? mapped[1] : trimmed;
  const family = isIP(candidate);
  if (family === 4) return candidate;
  if (family === 6) return candidate.toLowerCase();
  return undefined;
}

export function classifyAddress(value: unknown): AddressKind {
  const ip = normalizeIp(value);
  if (!ip) return 'invalid';
  const type = isIP(ip) === 4 ? 'ipv4' : 'ipv6';
  if (LOOPBACK.check(ip, type)) return 'loopback';
  if (PRIVATE.check(ip, type)) return 'private';
  if (CLOUDFLARE.check(ip, type)) return 'cloudflare';
  return 'public';
}

/** X-Forwarded-For entries, nearest hop first (rightmost entry first). */
function forwardedNearestFirst(header: unknown): string[] {
  const joined = Array.isArray(header)
    ? header.filter((v): v is string => typeof v === 'string').join(',')
    : typeof header === 'string'
      ? header
      : '';
  return joined
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .reverse();
}

export interface ClientIpResult {
  /** Rate-limit key: the client address, or `unknown`. */
  ip: string;
  /** Kind of each address from the TCP peer outwards; no addresses. */
  chain: AddressKind[];
  /** Index in `chain` of the address used as the client. */
  clientHop: number;
}

/**
 * @param peer TCP peer (`req.socket.remoteAddress`).
 * @param forwardedFor raw X-Forwarded-For header.
 */
export function resolveClientIp(
  peer: unknown,
  forwardedFor: unknown,
  mode: TrustProxyMode,
): ClientIpResult {
  const peerIp = normalizeIp(peer);
  if (mode !== 'render' || !peerIp) {
    // `none`, or a peer that is not an address (test doubles): key on the
    // peer as given; X-Forwarded-For is never read.
    const raw = typeof peer === 'string' ? peer.trim() : '';
    return {
      ip: peerIp ?? (raw || 'unknown'),
      chain: [classifyAddress(peer)],
      clientHop: 0,
    };
  }

  const addresses = [peerIp, ...forwardedNearestFirst(forwardedFor)];
  const chain = addresses.map((address) => classifyAddress(address));
  let cloudflareHopUsed = false;

  for (let hop = 0; hop < addresses.length; hop += 1) {
    const kind = chain[hop];
    const trusted =
      !cloudflareHopUsed &&
      (kind === 'loopback' || kind === 'private' || kind === 'cloudflare');
    if (trusted && kind === 'cloudflare') cloudflareHopUsed = true;

    const next = hop + 1 < addresses.length ? chain[hop + 1] : undefined;
    // Stop at the first untrusted address. Also stop at a trusted hop that
    // has nothing usable behind it: no entry, or one that is not an address.
    if (!trusted || next === undefined || next === 'invalid') {
      return {
        ip: normalizeIp(addresses[hop]) ?? 'unknown',
        chain,
        clientHop: hop,
      };
    }
  }
  // Not reached: the loop always returns on its last address.
  return { ip: peerIp, chain, clientHop: 0 };
}

/**
 * One line for logs, without addresses: e.g.
 * `loopback > private > cloudflare > [public] (+1 further left, ignored)`.
 */
export function describeClientIpChain(result: ClientIpResult): string {
  const shown = result.chain
    .slice(0, result.clientHop + 1)
    .map((kind, hop) => (hop === result.clientHop ? `[${kind}]` : kind))
    .join(' > ');
  const ignored = result.chain.length - result.clientHop - 1;
  return ignored > 0 ? `${shown} (+${ignored} further left, ignored)` : shown;
}
