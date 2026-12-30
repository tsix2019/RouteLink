import type { AgentEvent } from '@/api/services/agent';
import type { Outage, OutageCause } from '@/api/services/agent-diag';

/**
 * The unified timeline (design E): the plugin's events and outage log as rows, merged where one device
 * keeps flapping. Pure functions; the screens read the data through services/timeline.
 */

export type TimelineGroup = 'presence' | 'wifi' | 'wan' | 'limits' | 'anomaly' | 'system';
export const TIMELINE_GROUPS: readonly TimelineGroup[] = ['presence', 'wifi', 'wan', 'limits', 'anomaly', 'system'];

/**
 * Every type the timeline shows, in the order a merged row names them, and its group. `outage` stands for a
 * row of the outage log. `wan_address` (plugin 1.2.0, design F) and the three anomaly types (design G) are
 * listed already: older plugins simply never send them. `limit_applied` is for debugging and stays hidden;
 * unknown types are dropped.
 */
const TYPES = {
  device_new: 'presence',
  device_online: 'presence',
  device_offline: 'presence',
  wifi_connect: 'wifi',
  wifi_disconnect: 'wifi',
  wan_down: 'wan',
  wan_up: 'wan',
  outage: 'wan',
  wan_address: 'wan',
  quota_warn: 'limits',
  quota_exceeded: 'limits',
  quota_reset: 'limits',
  traffic_spike: 'anomaly',
  upload_high: 'anomaly',
  conns_high: 'anomaly',
  daemon_start: 'system',
  time_jump: 'system',
  commit_failed: 'system',
  data_recovered: 'system',
} as const satisfies Record<string, TimelineGroup>;

export type TimelineType = keyof typeof TYPES;
const ORDER = Object.keys(TYPES) as TimelineType[];

export function groupOf(type: string): TimelineGroup | null {
  return Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type as TimelineType] : null;
}

export interface TimelineItem {
  ts: number;
  type: TimelineType;
  group: TimelineGroup;
  mac?: string;
  /** The event's value as the plugin reports it (MHz, bytes, a reason code …); outages: their length in seconds. */
  value?: number;
  severe?: boolean;
  /** Outages only. */
  cause?: OutageCause;
  ongoing?: boolean;
}

/** wan_down / wan_up this close (seconds) to an outage that dropped the line are shown by the outage's row. */
const OUTAGE_SLACK = 60;

/**
 * Events and outages as timeline items, newest first. `fold` lists the outages whose WAN events are folded
 * away (default: `outages`); it can hold more than is shown, e.g. one that began before the range.
 */
export function toItems(
  events: readonly AgentEvent[],
  outages: readonly Outage[] = [],
  fold: readonly Outage[] = outages,
): TimelineItem[] {
  const drops = fold.filter((o) => o.cause !== 'upstream');
  const inDrop = (ts: number) => drops.some((o) => ts >= o.start - OUTAGE_SLACK && ts <= o.end + OUTAGE_SLACK);
  const items: TimelineItem[] = [];
  for (const e of events) {
    const group = e.type === 'outage' ? null : groupOf(e.type);
    if (!group) continue;
    if ((e.type === 'wan_down' || e.type === 'wan_up') && !e.mac && inDrop(e.ts)) continue;
    items.push({ ts: e.ts, type: e.type as TimelineType, group, mac: e.mac, value: e.value, severe: e.severe });
  }
  for (const o of outages) {
    items.push({ ts: o.start, type: 'outage', group: 'wan', value: o.duration, cause: o.cause, ongoing: o.ongoing });
  }
  return items.sort((a, b) => b.ts - a.ts);
}

export interface TimelineFilter {
  group?: TimelineGroup;
  mac?: string;
}

export const filterItems = (items: readonly TimelineItem[], f: TimelineFilter): TimelineItem[] =>
  items.filter((i) => (!f.group || i.group === f.group) && (!f.mac || i.mac === f.mac));

export interface TimelineRow {
  key: string;
  group: TimelineGroup;
  mac?: string;
  /** Newest and oldest event of the row (the same for a single event). */
  ts: number;
  first: number;
  /** The distinct types in the row, in display order. */
  types: TimelineType[];
  /** Newest first. */
  items: TimelineItem[];
  severe: boolean;
}

/** Events of one device and group this close together (seconds, each to the next) share a row. */
export const MERGE_GAP = 600;

/** Rows from items sorted newest first (toItems): runs of one device and group merged, outages alone. */
export function buildRows(items: readonly TimelineItem[], gap = MERGE_GAP): TimelineRow[] {
  const rows: TimelineRow[] = [];
  // The row each (group, device) is currently extending.
  const open = new Map<string, TimelineRow>();
  for (const item of items) {
    const scope = `${item.group}|${item.mac ?? ''}`;
    const row = item.type === 'outage' ? undefined : open.get(scope);
    if (row && row.first - item.ts <= gap) {
      row.items.push(item);
      row.first = item.ts;
      row.severe = row.severe || !!item.severe;
      const seen = new Set<TimelineType>([...row.types, item.type]);
      row.types = ORDER.filter((t) => seen.has(t));
      continue;
    }
    const fresh: TimelineRow = {
      key: `${scope}|${item.ts}|${item.type}`,
      group: item.group,
      mac: item.mac,
      ts: item.ts,
      first: item.ts,
      types: [item.type],
      items: [item],
      severe: !!item.severe,
    };
    rows.push(fresh);
    // An outage stands alone and ends the WAN run it interrupts.
    if (item.type === 'outage') open.delete(scope);
    else open.set(scope, fresh);
  }
  return rows;
}

/**
 * The local calendar day `offset` days before the one holding `now`, [midnight, next midnight) in epoch
 * seconds. Built from the calendar (Date fields), not by subtracting 24 h, so days across a DST change
 * come out right too.
 */
export function dayRange(offset: number, now: Date): { start: number; end: number } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate() - offset;
  return {
    start: Math.floor(new Date(y, m, d).getTime() / 1000),
    end: Math.floor(new Date(y, m, d + 1).getTime() / 1000),
  };
}

/** The last 7 days up to the next full minute: the overview card, a device's rows. Call it when fetching. */
export function recentRange(nowMs = Date.now()): { start: number; end: number } {
  const end = Math.floor(nowMs / 60_000) * 60 + 60;
  return { start: end - 7 * 86_400, end };
}
