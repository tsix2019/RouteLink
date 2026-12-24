import { prefixContains } from '@/utils/net';

import type { TailscaleStatus } from './tailscale';
import type { ZerotierNetwork } from './zerotier';

/** The host part of a router URL ("https://[fd7a::1]:8443/" → "fd7a::1"). */
export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Tailscale's address ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48; MagicDNS names end in .ts.net. */
export function viaTailscale(baseUrl: string, status?: Pick<TailscaleStatus, 'ips' | 'dnsName'>): boolean {
  const host = hostOf(baseUrl);
  if (!host) return false;
  if (status?.ips.includes(host) || (status?.dnsName && host === status.dnsName.toLowerCase())) return true;
  return host.endsWith('.ts.net') || prefixContains('100.64.0.0/10', host) || prefixContains('fd7a:115c:a1e0::/48', host);
}

/** The networks whose assigned subnet holds the router's address in the app's URL. */
export function viaZerotier(baseUrl: string, networks: Pick<ZerotierNetwork, 'id' | 'addresses'>[]): string[] {
  const host = hostOf(baseUrl);
  if (!host) return [];
  return networks.filter((n) => n.addresses.some((a) => prefixContains(a, host))).map((n) => n.id);
}
