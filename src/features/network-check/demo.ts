import { SITES, type IpResult, type LatencyResult, type Site } from './checks';

/**
 * Canned results for demo mode (no third-party requests): a typical split-routing setup, domestic
 * traffic direct and international traffic through a proxy. Addresses are documentation ranges.
 */
export function demoPublicIps(): IpResult[] {
  return [
    { id: 'bilibili', ok: true, info: { ip: '203.0.113.24', location: '中国 上海 电信', countryCode: 'CN' } },
    { id: 'ipip', ok: true, info: { ip: '203.0.113.24', location: '中国 上海 电信', countryCode: 'CN' } },
    { id: 'ipsb', ok: true, info: { ip: '198.51.100.7', location: 'Japan Tokyo Example Cloud', countryCode: 'JP' } },
    { id: 'ipify', ok: true, info: { ip: '198.51.100.7' } },
  ];
}

const BASE_MS: Record<Site['id'], number> = { baidu: 32, netease: 45, github: 190, youtube: 240, google: 225 };

/** Latencies with a little jitter so the sparklines move. */
export function demoLatency(random: () => number = Math.random): LatencyResult[] {
  return SITES.map((s) => ({ id: s.id, ms: Math.round(BASE_MS[s.id] * (0.8 + random() * 0.4)) }));
}
