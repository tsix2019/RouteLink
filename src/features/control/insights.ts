import type { Destination, DnsRecord } from '@/api/services/agent-control';
import type { AppLanguage } from '@/i18n';

import { appOf, type Service } from './services';

/**
 * Rankings and timelines for the destinations and DNS pages, computed on the phone from what the plugin
 * returns: destinations are summed per hour on the router, DNS records carry the second of each lookup.
 */

export interface Ranked {
  /** "svc:wechat", "site:example.com", "mac:AA:…", "unknown" or "other". */
  key: string;
  label: string;
  service?: Service;
  value: number;
  /** 0..1 of the total. */
  share: number;
  /** Items summed into this entry (the destinations of a service), or entries folded into "Other". */
  members: number;
}

export const OTHER = 'other';
export const UNKNOWN = 'unknown';

/** Sums values per key, biggest first. */
export function rank<T>(
  items: readonly T[],
  keyOf: (item: T) => { key: string; label: string; service?: Service },
  valueOf: (item: T) => number,
): Ranked[] {
  const map = new Map<string, Ranked>();
  let total = 0;
  for (const item of items) {
    const k = keyOf(item);
    const v = valueOf(item);
    total += v;
    const e = map.get(k.key) ?? { ...k, value: 0, share: 0, members: 0 };
    e.value += v;
    e.members += 1;
    map.set(k.key, e);
  }
  return [...map.values()]
    .map((e) => ({ ...e, share: total ? e.value / total : 0 }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

/** The first `n` entries and the rest folded into one "Other" entry (left out when empty). */
export function topWithOther(list: readonly Ranked[], n: number, otherLabel: string): Ranked[] {
  if (list.length <= n + 1) return [...list];
  const rest = list.slice(n);
  const other: Ranked = {
    key: OTHER,
    label: otherLabel,
    value: rest.reduce((s, r) => s + r.value, 0),
    share: rest.reduce((s, r) => s + r.share, 0),
    members: rest.length,
  };
  return [...list.slice(0, n), other];
}

/** Destinations by app (several hosts of one service add up); names the router did not know stay apart. */
export function rankDestinationsByApp(list: readonly Destination[], lang: AppLanguage, unknownLabel: string) {
  return rank(
    list,
    (d) => (d.host ? appOf(d.host, lang) : { key: UNKNOWN, label: unknownLabel }),
    (d) => d.rx + d.tx,
  );
}

export type DnsGrouping = 'app' | 'device';

/** Key of a DNS record for rankings and timelines: its app, or its device. */
export function dnsKey(
  r: DnsRecord,
  grouping: DnsGrouping,
  lang: AppLanguage,
  deviceName: (mac: string) => string,
): { key: string; label: string; service?: Service } {
  return grouping === 'device' ? { key: `mac:${r.mac}`, label: deviceName(r.mac) } : appOf(r.name, lang);
}

/** Bucket widths for activity charts, finest first. */
const STEPS = [60, 300, 600, 900, 1_800, 3_600, 7_200, 10_800, 21_600, 43_200, 86_400];

/** The finest step giving at most `maxBuckets` buckets over the span. */
export function bucketStep(span: number, maxBuckets = 48): number {
  return STEPS.find((s) => span / s <= maxBuckets) ?? STEPS[STEPS.length - 1];
}

const localMidnight = (t: number) => {
  const d = new Date(t * 1000);
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
};

export interface Bucket {
  /** Start, epoch seconds. */
  t: number;
  /** Lookups in [t, t + step); null where the records were not loaded. */
  count: number | null;
}

/**
 * Counts of `times` per bucket over [start, end), buckets at round local times (an hour bucket starts on
 * the hour). Buckets that end before `loadedFrom` have no data (only the newest records were loaded).
 */
export function activity(
  times: readonly number[],
  start: number,
  end: number,
  loadedFrom = start,
  step = bucketStep(end - start),
): { step: number; buckets: Bucket[] } {
  if (end <= start) return { step, buckets: [] };
  const base = localMidnight(start);
  const first = base + Math.floor((start - base) / step) * step;
  const n = Math.max(1, Math.ceil((end - first) / step));
  const counts = new Array<number>(n).fill(0);
  for (const t of times) {
    if (t < start || t >= end) continue;
    const i = Math.floor((t - first) / step);
    if (i >= 0 && i < n) counts[i] += 1;
  }
  return {
    step,
    buckets: counts.map((c, i) => {
      const t = first + i * step;
      return { t, count: t + step <= loadedFrom ? null : c };
    }),
  };
}

export interface TimelineRow {
  key: string;
  label: string;
  service?: Service;
  /** Epoch seconds of every lookup, oldest first. */
  times: number[];
}

/** The `n` keys with most records, each with the times of its records. */
export function timeline<T extends { ts: number }>(
  records: readonly T[],
  keyOf: (r: T) => { key: string; label: string; service?: Service },
  n: number,
): TimelineRow[] {
  const map = new Map<string, TimelineRow>();
  for (const r of records) {
    const k = keyOf(r);
    const row = map.get(k.key) ?? { ...k, times: [] };
    row.times.push(r.ts);
    map.set(k.key, row);
  }
  return [...map.values()]
    .sort((a, b) => b.times.length - a.times.length || a.label.localeCompare(b.label))
    .slice(0, n)
    .map((row) => ({ ...row, times: row.times.sort((a, b) => a - b) }));
}

/**
 * Times merged into pixel columns of `px` width over [start, end): [x, count] pairs, so a strip of thousands
 * of lookups draws as a few hundred ticks.
 */
export function columns(
  times: readonly number[],
  start: number,
  end: number,
  width: number,
  px = 2,
): [number, number][] {
  if (width <= 0 || end <= start) return [];
  const n = Math.max(1, Math.floor(width / px));
  const counts = new Map<number, number>();
  for (const t of times) {
    if (t < start || t >= end) continue;
    const i = Math.min(n - 1, Math.floor(((t - start) / (end - start)) * n));
    counts.set(i, (counts.get(i) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => [i * px, c]);
}

/** Color slot of each ranked key, in ranking order: the color follows the entry across the page's charts. */
export function colorSlots(keys: readonly string[], slots: number): Map<string, number> {
  const map = new Map<string, number>();
  for (const k of keys) {
    if (k === OTHER || map.size >= slots) continue;
    map.set(k, map.size);
  }
  return map;
}
