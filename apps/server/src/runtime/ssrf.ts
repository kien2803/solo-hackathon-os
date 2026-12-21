import dns from 'node:dns/promises';
import net from 'node:net';
import { DomainError } from '../domain/errors.js';

// SSRF guard for outbound fetch (research.fetch). An agent — or a
// malicious search result — must never reach internal addresses:
// loopback, RFC1918, link-local (cloud metadata 169.254.169.254),
// CGNAT, or IPv6 private ranges. Hostnames are DNS-resolved and EVERY
// answer must be public; redirects are followed manually so each hop is
// re-validated. Only ports 80/443 are allowed.
//
// SHOS_SEARCH_ALLOW_PRIVATE=1 opts back in for genuinely local corpora —
// an operator choice, not something an agent can flip.

const MAX_REDIRECTS = 5;

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;       // CGNAT
    if (a === 169 && b === 254) return true;                 // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && (b === 0 || b === 2)) return true;      // protocol assignments + TEST-NET-1
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return true; // benchmark + TEST-NET-2
    if (a === 203 && b === 0) return true;                   // TEST-NET-3
    return false;
  }
  if (net.isIPv6(ip)) {
    const n = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (n === '::' || n === '::1') return true;
    if (n.startsWith('::ffff:')) return isPrivateIp(n.slice(7));
    if (/^fe[89ab]/.test(n)) return true;                    // fe80::/10 link-local
    if (n.startsWith('fc') || n.startsWith('fd')) return true; // fc00::/7 unique local
    return false;
  }
  return true; // not an IP — fail closed
}

const blocked = (reason: string) =>
  new DomainError('RESEARCH_BLOCKED', `fetch target refused: ${reason}`, 400);

async function assertPublicTarget(url: string, allowPrivate: boolean): Promise<URL> {
  let parsed: URL;
  try { parsed = new URL(url); } catch {
    throw new DomainError('BAD_ARGS', `invalid url '${url}'`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DomainError('BAD_ARGS', `only http/https URLs can be fetched ('${parsed.protocol}')`);
  }
  if (parsed.username || parsed.password) {
    throw blocked('URLs with credentials are not allowed');
  }
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  if (port !== 80 && port !== 443) {
    throw blocked(`non-standard port ${port} — only 80/443`);
  }
  if (allowPrivate) return parsed;

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw blocked(`private/reserved address ${host}`);
    return parsed;
  }
  // Resolve the hostname — every answer must be public. Failing DNS is
  // fail-closed: an unresolvable or partially-private name is refused.
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw blocked(`cannot resolve '${host}'`);
  }
  if (addrs.length === 0) throw blocked(`cannot resolve '${host}'`);
  for (const a of addrs) {
    if (isPrivateIp(a.address)) {
      throw blocked(`'${host}' resolves to private address ${a.address}`);
    }
  }
  return parsed;
}

/**
 * Fetch `url` following up to MAX_REDIRECTS redirects, re-validating
 * every hop through the SSRF rules. Returns the final Response.
 */
export async function guardedFetch(
  url: string,
  opts: {
    timeoutMs: number;
    headers?: Record<string, string>;
    allowPrivate?: boolean;
  },
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await assertPublicTarget(current, opts.allowPrivate ?? false);
    let res: Response;
    try {
      res = await fetch(target, {
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs),
        headers: opts.headers,
      });
    } catch (e) {
      throw new DomainError('RESEARCH_FETCH',
        `fetch failed: ${(e as Error).message}`, 502);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res; // bodyless redirect — surface as-is
      // Resolve relative redirects against the current URL.
      current = new URL(loc, target).toString();
      continue;
    }
    return res;
  }
  throw blocked(`too many redirects (>${MAX_REDIRECTS})`);
}
