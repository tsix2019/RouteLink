import type { WanAddressRecord } from '@/api/services/agent-diag';

/** "203.0.113.45 · 2001:db8:1::/56": the addresses of a record, without its reason. */
export const wanAddressText = (r: Pick<WanAddressRecord, 'ipv4' | 'prefix'>): string =>
  [r.ipv4, r.prefix].filter(Boolean).join(' · ');

/** Interfaces whose page links to the address history: the WAN ones, by name or by the default route. */
export const isWanInterface = (i: { name: string; hasDefaultRoute: boolean }): boolean =>
  i.hasDefaultRoute || i.name === 'wan' || i.name === 'wan6';
