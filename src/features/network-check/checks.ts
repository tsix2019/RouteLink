/**
 * Network check (overview card): public IP from several lookup services and the latency to a few
 * well-known sites, measured from this phone. Pure parts (sources, parsers, verdict, colouring) live
 * here; the network runners are in `run.ts`.
 */

import { countryCodeOf, countryOfRegion, validCountryCode } from './countries';

export type Region = 'domestic' | 'international';

export interface IpInfo {
  ip: string;
  /** Country / region / city / ISP as the service words it, when it gives any. */
  location?: string;
  /** ISO 3166 alpha-2 code of the country, for the flag: sent by the service or read from its wording. */
  countryCode?: string;
}

export interface IpSource {
  id: 'bilibili' | 'ipip' | 'ipsb' | 'ipify';
  /** Shown as the tile title; brand names are not translated. */
  name: string;
  region: Region;
  url: string;
  parse(json: unknown): IpInfo | null;
}

export type IpResult = { id: IpSource['id']; ok: true; info: IpInfo } | { id: IpSource['id']; ok: false };

export interface Site {
  id: 'baidu' | 'netease' | 'github' | 'youtube' | 'google';
  region: Region;
  /** A small resource that answers quickly; any HTTP status counts as reachable. */
  url: string;
}

export interface LatencyResult {
  id: Site['id'];
  /** Time to the response headers, or null for a failure / timeout. */
  ms: number | null;
}

export type LatencyLevel = 'good' | 'warning' | 'bad';

export type Verdict = 'same' | 'split' | 'intl-blocked' | 'unknown';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;
/** Loose check: dotted IPv4 or anything hex-and-colons that looks like IPv6. */
export function looksLikeIp(s: string): boolean {
  if (IPV4.test(s)) return s.split('.').every((p) => Number(p) <= 255);
  return /^[0-9a-f:.]+$/i.test(s) && s.includes(':');
}

export const ipFamily = (ip: string): 4 | 6 => (ip.includes(':') ? 6 : 4);

/** Joins location parts, skipping blanks and repeats ("中国 上海 上海 电信" → "中国 上海 电信"). */
export function joinLocation(parts: readonly unknown[]): string | undefined {
  const out: string[] = [];
  for (const p of parts) {
    const s = str(p);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.length ? out.join(' ') : undefined;
}

function info(ip: unknown, location?: string, countryCode?: string): IpInfo | null {
  const s = str(ip);
  if (!s || !looksLikeIp(s)) return null;
  const out: IpInfo = { ip: s };
  if (location) out.location = location;
  if (countryCode) out.countryCode = countryCode;
  return out;
}

/** api.live.bilibili.com getIpInfo: `{code: 0, data: {addr, country, province, city, isp}}`. */
export function parseBilibili(json: unknown): IpInfo | null {
  if (!isObject(json) || json.code !== 0 || !isObject(json.data)) return null;
  const d = json.data;
  return info(d.addr, joinLocation([d.country, d.province, d.city, d.isp]), countryOfRegion(d.country, d.province));
}

/** myip.ipip.net/json: `{ret: "ok", data: {ip, location: [country, province, city, org, isp]}}`. */
export function parseIpip(json: unknown): IpInfo | null {
  if (!isObject(json) || json.ret !== 'ok' || !isObject(json.data)) return null;
  const d = json.data;
  const loc: unknown[] = Array.isArray(d.location) ? d.location : [];
  return info(d.ip, loc.length ? joinLocation(loc) : undefined, countryOfRegion(loc[0], loc[1]));
}

/** api.ip.sb/geoip: `{ip, country, region, city, isp, organization, ...}`. */
export function parseIpSb(json: unknown): IpInfo | null {
  if (!isObject(json)) return null;
  return info(
    json.ip,
    joinLocation([json.country, json.region, json.city, json.isp ?? json.organization]),
    validCountryCode(json.country_code) ?? countryCodeOf(json.country),
  );
}

/** api.ipify.org?format=json: `{ip}` only. */
export function parseIpify(json: unknown): IpInfo | null {
  if (!isObject(json)) return null;
  return info(json.ip);
}

export const IP_SOURCES: readonly IpSource[] = [
  {
    id: 'bilibili',
    name: 'Bilibili',
    region: 'domestic',
    url: 'https://api.live.bilibili.com/xlive/web-room/v1/index/getIpInfo',
    parse: parseBilibili,
  },
  { id: 'ipip', name: 'IPIP.NET', region: 'domestic', url: 'https://myip.ipip.net/json', parse: parseIpip },
  { id: 'ipsb', name: 'IP.SB', region: 'international', url: 'https://api.ip.sb/geoip', parse: parseIpSb },
  {
    id: 'ipify',
    name: 'IPIFY',
    region: 'international',
    url: 'https://api.ipify.org?format=json',
    parse: parseIpify,
  },
];

export const SITES: readonly Site[] = [
  { id: 'baidu', region: 'domestic', url: 'https://www.baidu.com/favicon.ico' },
  { id: 'netease', region: 'domestic', url: 'https://music.163.com/favicon.ico' },
  { id: 'github', region: 'international', url: 'https://github.com/favicon.ico' },
  { id: 'youtube', region: 'international', url: 'https://www.youtube.com/generate_204' },
  { id: 'google', region: 'international', url: 'https://www.google.com/generate_204' },
];

/** The hosts the card contacts, for the opt-in explanation. */
// Plain string work: React Native's URL polyfill does not implement every getter.
export const hostOf = (url: string) => url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0];
export const CONTACTED_HOSTS: readonly string[] = [...IP_SOURCES, ...SITES].map((s) => hostOf(s.url));

export const LATENCY_TIMEOUT_MS = 5_000;

export function latencyLevel(ms: number | null | undefined): LatencyLevel {
  if (ms == null || !Number.isFinite(ms)) return 'bad';
  if (ms < 300) return 'good';
  if (ms < 1000) return 'warning';
  return 'bad';
}

/**
 * Split-routing verdict from the egress IPs seen by domestic and international lookup services. A
 * shared IP means one exit; different IPs of the same family mean split routing. An IPv6 answer is
 * not compared with an IPv4 one (dual-stack phones often reach one service over each).
 */
export function splitVerdict(results: readonly IpResult[], sources: readonly IpSource[] = IP_SOURCES): Verdict {
  const regionOf = new Map(sources.map((s) => [s.id, s.region]));
  const ips = (region: Region) =>
    results.flatMap((r) => (r.ok && regionOf.get(r.id) === region ? [r.info.ip] : []));
  const domestic = ips('domestic');
  const intl = ips('international');
  if (domestic.length && !intl.length) return 'intl-blocked';
  if (!domestic.length || !intl.length) return 'unknown';
  if (domestic.some((ip) => intl.includes(ip))) return 'same';
  const crossFamilyOnly = !domestic.some((d) => intl.some((i) => ipFamily(i) === ipFamily(d)));
  return crossFamilyOnly ? 'unknown' : 'split';
}
