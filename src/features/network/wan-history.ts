import type { WanAddressRecord } from '@/api/services/agent-diag';
import type { AppT } from '@/i18n';

/** routelinkd writes a `wan_address` event when the change has settled, about a minute after the record. */
const EVENT_LAG_SEC = 600;

/** "203.0.113.45 · 2001:db8:1::/56": the addresses of a record, without its reason. */
export const wanAddressText = (r: Pick<WanAddressRecord, 'ipv4' | 'prefix'>): string =>
  [r.ipv4, r.prefix].filter(Boolean).join(' · ');

/** Interfaces whose page links to the address history: the WAN ones, by name or by the default route. */
export const isWanInterface = (i: { name: string; hasDefaultRoute: boolean }): boolean =>
  i.hasDefaultRoute || i.name === 'wan' || i.name === 'wan6';

/** The record a `wan_address` event announced: the newest one at or before it, at most ten minutes earlier. */
export function recordForEvent(
  event: { ts: number; type: string },
  records: readonly WanAddressRecord[],
): WanAddressRecord | undefined {
  if (event.type !== 'wan_address') return undefined;
  let best: WanAddressRecord | undefined;
  for (const r of records) {
    if (r.reason === 'initial' || r.ts > event.ts || r.ts < event.ts - EVENT_LAG_SEC) continue;
    if (!best || r.ts > best.ts) best = r;
  }
  return best;
}

/** A `wan_address` event with the addresses it changed to; undefined when the history has no such record. */
export function wanAddressEventText(
  t: AppT,
  event: { ts: number; type: string },
  records: readonly WanAddressRecord[],
): string | undefined {
  const r = recordForEvent(event, records);
  if (!r) return undefined;
  return t(`network:wanHistory.event.${r.reason === 'redial' ? 'redial' : 'changed'}`, {
    address: wanAddressText(r),
  });
}
