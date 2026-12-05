import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Outbound requests go only to public internet addresses. Customers type domains and website addresses, so a
 * crafted one (or a redirect) must never reach this server's own network: localhost, the cloud metadata service
 * (169.254.169.254), or private ranges.
 * shortcut: checks the address DNS gives now; a host that switches answers between this check and the connection
 * (DNS rebinding) isn't caught. Pin the resolved IP in the connection if that ever matters.
 */
const V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const;
const v4num = (ip: string) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const n = v4num(ip);
    return V4.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4num(base) / 2 ** (32 - bits)));
  }
  if (isIP(ip) === 6) {
    const a = ip.toLowerCase();
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/) ?? a.match(/^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a) || a.startsWith('2001:db8');
  }
  return true; // not an address at all: refuse
}

const seen = new Map<string, { ok: boolean; at: number }>();
/** http(s) to a host whose every address is public. Results are remembered 10 minutes per host. */
export async function isPublicUrl(u: URL): Promise<boolean> {
  if (process.env.FETCH_ALLOW_PRIVATE === '1') return true; // tests only: they run local servers
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(host)) return false;
  if (isIP(host)) return !isPrivateIp(host);
  const hit = seen.get(host);
  if (hit && Date.now() - hit.at < 600_000) return hit.ok;
  let ok = false;
  try {
    const addrs = await lookup(host, { all: true });
    ok = addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch { ok = false; }
  seen.set(host, { ok, at: Date.now() });
  return ok;
}
