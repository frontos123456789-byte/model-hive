import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type DnsLookup = (hostname: string) => Promise<ResolvedAddress[]>;

const blocked = new BlockList();
blocked.addSubnet('0.0.0.0', 8, 'ipv4');
blocked.addSubnet('10.0.0.0', 8, 'ipv4');
blocked.addSubnet('100.64.0.0', 10, 'ipv4');
blocked.addSubnet('127.0.0.0', 8, 'ipv4');
blocked.addSubnet('169.254.0.0', 16, 'ipv4');
blocked.addSubnet('172.16.0.0', 12, 'ipv4');
blocked.addSubnet('192.0.0.0', 24, 'ipv4');
blocked.addSubnet('192.0.2.0', 24, 'ipv4');
blocked.addSubnet('192.168.0.0', 16, 'ipv4');
blocked.addSubnet('198.18.0.0', 15, 'ipv4');
blocked.addSubnet('198.51.100.0', 24, 'ipv4');
blocked.addSubnet('203.0.113.0', 24, 'ipv4');
blocked.addSubnet('224.0.0.0', 4, 'ipv4');
blocked.addSubnet('240.0.0.0', 4, 'ipv4');
blocked.addAddress('255.255.255.255', 'ipv4');
blocked.addAddress('::', 'ipv6');
blocked.addAddress('::1', 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.google.com',
  'metadata.goog',
  'instance-data',
]);

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

function hexPairToIpv4(high: string, low: string): string | null {
  const a = Number.parseInt(high, 16);
  const b = Number.parseInt(low, 16);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || a > 0xffff || b > 0xffff) return null;
  return `${(a >> 8) & 255}.${a & 255}.${(b >> 8) & 255}.${b & 255}`;
}

/** Unwrap IPv4-mapped, 6to4 and similar forms so the private check sees the real address. */
export function canonicalIp(raw: string): { address: string; family: 'ipv4' | 'ipv6' } | null {
  let ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return null;
  const dottedMapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dottedMapped?.[1]) ip = dottedMapped[1];
  const hexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped?.[1] && hexMapped[2]) {
    const v4 = hexPairToIpv4(hexMapped[1], hexMapped[2]);
    if (v4) ip = v4;
  }
  const sixToFour = ip.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/);
  if (sixToFour?.[1] && sixToFour[2]) {
    const v4 = hexPairToIpv4(sixToFour[1], sixToFour[2]);
    if (v4) ip = v4;
  }
  const family = isIP(ip);
  if (family === 4) return { address: ip, family: 'ipv4' };
  if (family === 6) return { address: ip, family: 'ipv6' };
  return null;
}

export function ipIsBlocked(raw: string): boolean {
  const parsed = canonicalIp(raw);
  if (!parsed) return true;
  return blocked.check(parsed.address, parsed.family);
}

export async function defaultLookup(hostname: string): Promise<ResolvedAddress[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => ({ address: record.address, family: record.family }));
}

function hostnameBlocked(hostname: string): boolean {
  const host = hostname.replace(/\.$/, '').toLowerCase();
  if (!host || host.includes('%')) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^\d+$/.test(host) || /^0x[0-9a-f.]+$/i.test(host)) return true;
  if (!host.includes('.') && !canonicalIp(host)) return true;
  return false;
}

/**
 * Accept only http(s) URLs whose host resolves entirely to public addresses.
 * Call again for every redirect target.
 */
export async function assertPublicHttpUrl(input: string, resolveHost: DnsLookup = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SsrfError('Некорректный адрес');
  }
  if (url.username || url.password) throw new SsrfError('Адрес с логином не принимается');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SsrfError('Разрешены только http и https');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (hostnameBlocked(hostname)) throw new SsrfError('Этот адрес закрыт');
  const literal = canonicalIp(hostname);
  if (literal) {
    if (ipIsBlocked(literal.address)) throw new SsrfError('Этот адрес закрыт');
    return url;
  }
  let records: ResolvedAddress[];
  try {
    records = await resolveHost(hostname);
  } catch {
    throw new SsrfError('Не удалось разрешить имя');
  }
  if (records.length === 0) throw new SsrfError('Не удалось разрешить имя');
  for (const record of records) {
    if (ipIsBlocked(record.address)) throw new SsrfError('Этот адрес закрыт');
  }
  return url;
}

export interface GuardedResponse {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

export async function guardedFetch(
  input: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    signal: AbortSignal;
    maxBytes?: number;
    timeoutMs?: number;
    maxRedirects?: number;
    lookup?: DnsLookup;
    fetchImpl?: typeof fetch;
  },
): Promise<GuardedResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookupHost = options.lookup ?? defaultLookup;
  const maxBytes = options.maxBytes ?? 800_000;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxRedirects = options.maxRedirects ?? 3;
  let current = await assertPublicHttpUrl(input, lookupHost);
  let method = options.method ?? 'GET';
  let body = method === 'POST' ? options.body : undefined;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([options.signal, timeout]);
    let response: Response;
    try {
      response = await fetchImpl(current, {
        method,
        redirect: 'manual',
        headers: {
          'user-agent': 'ModelHiveAgent/1.0',
          accept: 'text/html,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.1',
          ...options.headers,
        },
        body,
        signal,
      });
    } catch (error) {
      if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const message = error instanceof Error ? error.message : 'сеть недоступна';
      throw new SsrfError(message.includes('abort') || message.includes('Timeout') ? 'Сайт не ответил вовремя' : 'Не удалось открыть адрес');
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new SsrfError('Редирект без адреса');
      if (method !== 'GET') throw new SsrfError('Редирект для этого запроса не принимается');
      current = await assertPublicHttpUrl(new URL(location, current).toString(), lookupHost);
      body = undefined;
      continue;
    }

    const contentType = response.headers.get('content-type') ?? '';
    const reader = response.body?.getReader();
    if (!reader) {
      return { url: current.toString(), status: response.status, contentType, body: '' };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const read = await reader.read();
        if (read.done) break;
        total += read.value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new SsrfError('Ответ слишком большой');
        }
        chunks.push(read.value);
      }
    } catch (error) {
      if (error instanceof SsrfError) throw error;
      if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new SsrfError('Не удалось дочитать ответ');
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    return { url: current.toString(), status: response.status, contentType, body: text };
  }
  throw new SsrfError('Слишком много редиректов');
}
