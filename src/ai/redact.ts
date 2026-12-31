/**
 * Design §18 privacy: what tool results may tell the AI provider. Four kinds of data can be switched off one by
 * one; masking (on by default) hides the device-specific half of MAC addresses and public IP addresses.
 * Passwords and keys never go out, whatever the settings.
 */
export interface Privacy {
  /** Device names and host names. */
  names: boolean;
  /** IP addresses. */
  ips: boolean;
  /** MAC addresses. */
  macs: boolean;
  /** System log lines. */
  logs: boolean;
  /** Mask MAC addresses and public IP addresses. */
  mask: boolean;
}

export const DEFAULT_PRIVACY: Privacy = { names: true, ips: true, macs: true, logs: true, mask: true };

const MAC = /\b([0-9a-f]{2})[:-]([0-9a-f]{2})[:-]([0-9a-f]{2})[:-][0-9a-f]{2}[:-][0-9a-f]{2}[:-][0-9a-f]{2}\b/gi;
const IPV4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
/** IPv6-looking runs (at least two colons) with an optional "/len"; isIpv6 decides. No lookbehind (Hermes). */
const IPV6 =
  /(^|[^0-9a-z:.]|\b[a-z][a-z0-9]*:)((?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})(\/\d{1,3})?(?![0-9a-z:])(?!\.\d)/gi;

/** A complete IPv6 address: eight groups, or fewer around a single "::". Clock times and MACs are not. */
export function isIpv6(s: string): boolean {
  if (s === '::') return false; // the unspecified address is not worth masking; a bare "::" is usually punctuation
  const halves = s.split('::');
  if (halves.length > 2) return false;
  const groups = halves.flatMap((h) => (h ? h.split(':') : []));
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false;
  return halves.length === 2 ? groups.length <= 7 : groups.length === 8;
}

/** The eight groups of an IPv6 address, "::" expanded, leading zeros dropped. */
function ipv6Groups(ip: string): string[] {
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === undefined ? [] : Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0');
  return [...h, ...fill, ...t].map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}

/** Keeps the manufacturer part (OUI). */
export const maskMac = (mac: string) => mac.replace(MAC, (_m, a, b, c) => `${a}:${b}:${c}:**:**:**`.toUpperCase());

export function isPrivateIp(ip: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a === 0
    );
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || /^fe[89ab][0-9a-f]:/.test(v6) || /^f[cd][0-9a-f]{2}:/.test(v6);
}

/** Public addresses keep their network half: "203.0.*.*", "2001:db8:1234::*". */
export function maskIp(ip: string): string {
  if (isPrivateIp(ip)) return ip;
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.*.*`;
  if (ip.includes(':')) return `${ipv6Groups(ip).slice(0, 3).join(':')}::*`;
  return ip;
}

/** An address as the provider may see it, or undefined when addresses are off. */
export function ipOut(ip: string | null | undefined, p: Privacy): string | undefined {
  if (!ip || !p.ips) return undefined;
  return p.mask ? maskIp(ip) : ip;
}

export function macOut(mac: string | null | undefined, p: Privacy): string | undefined {
  if (!mac || !p.macs) return undefined;
  return p.mask ? maskMac(mac) : mac.toUpperCase();
}

export const nameOut = (name: string | null | undefined, p: Privacy): string | undefined =>
  name && p.names ? name : undefined;

/** Free text (log lines): MACs and addresses follow the same rules as fields. */
export function scrubText(text: string, p: Privacy): string {
  let out = text.replace(MAC, (m) => macOut(m, p) ?? '[mac]');
  out = out.replace(IPV4, (m) => {
    if (m.split('.').some((n) => Number(n) > 255)) return m;
    return ipOut(m, p) ?? '[ip]';
  });
  // IPv6 too: the WAN's prefix shows up in odhcp6c and pppd lines (plan F)
  out = out.replace(IPV6, (m, pre: string, cand: string, len: string | undefined, at: number, whole: string) => {
    let ip = cand;
    let trail = '';
    // "<addr>: message": the regex swallowed the colon that ends the address
    const next = whole[at + m.length];
    if (!isIpv6(ip) && ip.endsWith(':') && !len && (next === undefined || /[\s,;)\]]/.test(next))) {
      ip = ip.slice(0, -1);
      trail = ':';
    }
    if (!isIpv6(ip)) return m;
    const shown = ipOut(ip, p);
    if (shown === undefined) return `${pre}[ip]${trail}`;
    // A link-local EUI-64 address carries the device's MAC: treat that half like a MAC
    const g = ipv6Groups(ip);
    if (/^fe[89ab][0-9a-f]$/.test(g[0]) && g.length === 8 && /ff$/.test(g[5]) && /^fe/.test(g[6])) {
      if (!p.macs) return `${pre}[mac]${trail}`;
      if (p.mask) return `${pre}${g.slice(0, 3).join(':')}::*${trail}`;
    }
    return shown === ip ? `${pre}${ip}${trail}${len ?? ''}` : `${pre}${shown}${trail}`;
  });
  return out;
}

const SECRET = /^(key|password|passwd|psk|private_?key|preshared_?key|secret|token|auth|sae_password|wpa_passphrase)$/i;

/** Drops secret fields at any depth, and fields left undefined by the privacy rules. */
export function stripSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripSecrets(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET.test(k) || v === undefined) continue;
      out[k] = stripSecrets(v);
    }
    return out as T;
  }
  return value;
}
