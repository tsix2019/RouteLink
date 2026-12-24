import type { RouterConnection } from '../connection/types';
import { UbusError } from '../ubus/errors';
import {
  agentEvents,
  agentHistory,
  agentSummary,
  getAgentDevices,
  getAgentStatus,
  type AgentEvent,
  type AgentEventType,
  type AgentInfo,
  type HistoryPoint,
} from './agent';
import { agentDnsLog, type DnsRecord } from './agent-control';
import { list, mac as macOf, num, obj, str, strings } from './agent-parse';
import { getInterfaces, pickWan } from './network';

/**
 * Monthly and weekly traffic reports. The router plugin (routelinkd) gives everything; without it nlbwmon
 * (per-device totals per accounting period) and vnstat (WAN totals per day) stand in for parts of it.
 * Periods are calendar months and Monday-to-Sunday weeks in the phone's time zone.
 */

export type ReportKind = 'month' | 'week';

export interface ReportPeriod {
  kind: ReportKind;
  /** Epoch seconds, local midnight. */
  start: number;
  /** Exclusive. */
  end: number;
}

export type ReportSource = 'plugin' | 'nlbwmon' | 'vnstat';

export interface Bytes {
  rx: number;
  tx: number;
}

export interface DeviceUsage extends Bytes {
  mac: string;
}

export interface TrafficReport {
  period: ReportPeriod;
  previous: ReportPeriod;
  sources: ReportSource[];
  /** The period is still running: everything is "so far". */
  partial: boolean;
  /** The data covers the period up to here (now, for a running period). */
  until: number;
  /** Download / upload of the devices (plugin, nlbwmon) or of the WAN interface (vnstat). */
  total: Bytes | null;
  previousTotal: Bytes | null;
  /** Busiest first, at most TOP. */
  topDevices: DeviceUsage[] | null;
  /** Devices with traffic in the period. */
  deviceCount: number | null;
  /** One point per local day of the period (up to now); null where there is no data. */
  days: HistoryPoint[] | null;
  /** Devices first seen in the period (nlbwmon: not in the previous period). */
  newDevices: string[] | null;
  topDomains: { name: string; count: number }[] | null;
  /** DNS lookups counted for topDomains; the plugin keeps the log for a few days only. */
  dnsSample: { records: number; since: number; truncated: boolean } | null;
  /** Longest online first, at most TOP. */
  longestOnline: { mac: string; seconds: number }[] | null;
  /** The data starts later than the period (installed meanwhile, or the oldest data was dropped). */
  dataSince: number | null;
}

export const TOP = 5;

// ---- periods ----

const sec = (d: Date) => Math.floor(d.getTime() / 1000);
const dateOf = (t: number) => new Date(t * 1000);

/** The month or week (Monday first) holding `at`. */
export function periodOf(kind: ReportKind, at: Date): ReportPeriod {
  if (kind === 'month') {
    return {
      kind,
      start: sec(new Date(at.getFullYear(), at.getMonth(), 1)),
      end: sec(new Date(at.getFullYear(), at.getMonth() + 1, 1)),
    };
  }
  const back = (at.getDay() + 6) % 7;
  const monday = new Date(at.getFullYear(), at.getMonth(), at.getDate() - back);
  return {
    kind,
    start: sec(monday),
    end: sec(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7)),
  };
}

/** `n` periods later (negative: earlier). Built from calendar dates, so DST days are no trouble. */
export function shiftPeriod(p: ReportPeriod, n: number): ReportPeriod {
  const d = dateOf(p.start);
  const at =
    p.kind === 'month'
      ? new Date(d.getFullYear(), d.getMonth() + n, 1)
      : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * n);
  return periodOf(p.kind, at);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** "2026-11-01" for a local date. */
export const localDate = (t: number) => {
  const d = dateOf(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** "month:2026-11-01", "week:2026-12-14": route parameter and what the background check remembers. */
export const periodKey = (p: ReportPeriod) => `${p.kind}:${localDate(p.start)}`;

export function parsePeriodKey(key: string | undefined): ReportPeriod | null {
  const m = /^(month|week):(\d{4})-(\d{2})-(\d{2})$/.exec(key ?? '');
  if (!m) return null;
  return periodOf(m[1] as ReportKind, new Date(Number(m[2]), Number(m[3]) - 1, Number(m[4])));
}

/** The last period that is over at `now`. */
export const lastCompleted = (kind: ReportKind, now: Date) => shiftPeriod(periodOf(kind, now), -1);

// ---- pure calculations ----

/** Change from `previous` to `current` as a ratio (0.12 = +12 %); null without a base to compare with. */
export function change(current: Bytes | null, previous: Bytes | null): number | null {
  if (!current || !previous) return null;
  const before = previous.rx + previous.tx;
  if (before <= 0) return null;
  return (current.rx + current.tx) / before - 1;
}

export const busiest = <T extends Bytes>(devices: readonly T[], n = TOP): T[] =>
  [...devices].filter((d) => d.rx + d.tx > 0).sort((a, b) => b.rx + b.tx - (a.rx + a.tx)).slice(0, n);

/** Points summed per local day of [start, min(end, now)); every day is there, null when it has no data. */
export function dailyTotals(points: readonly HistoryPoint[], start: number, end: number): HistoryPoint[] {
  const days: HistoryPoint[] = [];
  const s = dateOf(start);
  for (let k = 0; ; k++) {
    const t = sec(new Date(s.getFullYear(), s.getMonth(), s.getDate() + k));
    if (t >= end) break;
    days.push({ t, rx: null, tx: null });
  }
  let i = 0;
  for (const p of [...points].sort((a, b) => a.t - b.t)) {
    if (p.t < start || p.t >= end) continue;
    while (i + 1 < days.length && days[i + 1].t <= p.t) i++;
    const day = days[i];
    if (p.rx !== null) day.rx = (day.rx ?? 0) + p.rx;
    if (p.tx !== null) day.tx = (day.tx ?? 0) + p.tx;
  }
  return days;
}

/**
 * Online time per device in [start, end) from the plugin's online/offline events. A device's state before
 * its first event in the range is the opposite of that event; a device with no event at all kept one state
 * throughout: online when it had traffic (`active`), from when it was first seen.
 */
export function onlineDurations(
  events: readonly Pick<AgentEvent, 'ts' | 'type' | 'mac'>[],
  start: number,
  end: number,
  active: ReadonlyMap<string, number> = new Map(),
): Map<string, number> {
  const byMac = new Map<string, { ts: number; on: boolean }[]>();
  for (const e of events) {
    if (!e.mac || e.ts < start || e.ts >= end) continue;
    if (e.type !== 'device_online' && e.type !== 'device_offline') continue;
    const list = byMac.get(e.mac) ?? [];
    list.push({ ts: e.ts, on: e.type === 'device_online' });
    byMac.set(e.mac, list);
  }
  const out = new Map<string, number>();
  for (const [mac, list] of byMac) {
    list.sort((a, b) => a.ts - b.ts);
    let on = !list[0].on;
    let since = Math.max(start, active.get(mac) ?? start);
    let total = 0;
    for (const e of list) {
      if (on && !e.on) total += Math.max(0, e.ts - since);
      if (!on && e.on) since = e.ts;
      on = e.on;
    }
    if (on) total += Math.max(0, end - since);
    out.set(mac, total);
  }
  for (const [mac, firstSeen] of active) {
    if (!out.has(mac)) out.set(mac, Math.max(0, end - Math.max(start, firstSeen)));
  }
  return out;
}

export const longest = (durations: ReadonlyMap<string, number>, n = TOP) =>
  [...durations]
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([mac, seconds]) => ({ mac, seconds }));

/** Most looked-up names, lower case without the root dot; reverse lookups are left out. */
export function topDomains(records: readonly Pick<DnsRecord, 'name' | 'type'>[], n = TOP) {
  const counts = new Map<string, number>();
  for (const r of records) {
    const name = r.name.toLowerCase().replace(/\.$/, '');
    if (!name || r.type === 'PTR' || name.endsWith('.arpa')) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([name, count]) => ({ name, count }));
}

// ---- nlbwmon ----

/** `nlbwmon-action periods`: the start dates of its accounting periods. */
export const parseNlbwPeriods = (raw: string): string[] => {
  try {
    return strings(obj(JSON.parse(raw)).periods).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  } catch {
    return [];
  }
};

/** `nlbw -c json -g mac`: { columns: [...], data: [[...], ...] }, one row per MAC. */
export function parseNlbw(raw: string): DeviceUsage[] {
  let r: Record<string, unknown>;
  try {
    r = obj(JSON.parse(raw));
  } catch {
    return [];
  }
  const columns = strings(r.columns);
  const at = (name: string) => columns.indexOf(name);
  const [m, rx, tx] = [at('mac'), at('rx_bytes'), at('tx_bytes')];
  if (m < 0 || rx < 0 || tx < 0) return [];
  const byMac = new Map<string, DeviceUsage>();
  for (const row of list(r.data)) {
    if (!Array.isArray(row)) continue;
    const mac = macOf(row[m]);
    if (!mac || mac === '00:00:00:00:00:00') continue;
    const d = byMac.get(mac) ?? { mac, rx: 0, tx: 0 };
    d.rx += num(row[rx]);
    d.tx += num(row[tx]);
    byMac.set(mac, d);
  }
  return [...byMac.values()];
}

const NLBW_ACTION = '/usr/libexec/nlbwmon-action';

async function exec(conn: RouterConnection, command: string, params: string[]): Promise<string | null> {
  try {
    const r = obj(await conn.call('file', 'exec', { command, params }, { timeoutMs: 20_000 }));
    return num(r.code) === 0 ? str(r.stdout) : null;
  } catch (error) {
    // Not installed (no ACL for it) or not allowed: this source is just not there.
    if (error instanceof UbusError) return null;
    throw error;
  }
}

/** Per-device totals of the nlbwmon periods starting on the period's first day (and the one before). */
async function fromNlbwmon(conn: RouterConnection, period: ReportPeriod, previous: ReportPeriod) {
  const out = await exec(conn, NLBW_ACTION, ['periods']);
  if (out === null) return null;
  const periods = new Set(parseNlbwPeriods(out));
  const read = async (p: ReportPeriod) => {
    if (!periods.has(localDate(p.start))) return null;
    const json = await exec(conn, NLBW_ACTION, ['download', '-f', 'json', '-t', localDate(p.start), '-g', 'mac']);
    return json === null ? null : parseNlbw(json);
  };
  const [current, before] = await Promise.all([read(period), read(previous)]);
  if (!current) return null;
  return { current, before };
}

// ---- vnstat ----

interface VnDay {
  t: number;
  rx: number;
  tx: number;
}

/** `vnstat --json d|m`: days (or months) of one interface, as local midnights. */
export function parseVnstat(raw: string, iface?: string): { iface: string; entries: VnDay[] } | null {
  let r: Record<string, unknown>;
  try {
    r = obj(JSON.parse(raw));
  } catch {
    return null;
  }
  const ifaces = list(r.interfaces).map(obj);
  const total = (i: Record<string, unknown>) => {
    const t = obj(obj(i.traffic).total);
    return num(t.rx) + num(t.tx);
  };
  // The WAN device when vnstat watches it, else the busiest interface.
  const pick =
    ifaces.find((i) => iface && str(i.name) === iface) ?? [...ifaces].sort((a, b) => total(b) - total(a))[0];
  if (!pick) return null;
  const traffic = obj(pick.traffic);
  const rows = list(traffic.day ?? traffic.month).map(obj);
  return {
    iface: str(pick.name),
    entries: rows.map((e) => {
      const d = obj(e.date);
      return { t: sec(new Date(num(d.year), num(d.month) - 1, num(d.day, 1))), rx: num(e.rx), tx: num(e.tx) };
    }),
  };
}

const sumIn = (entries: readonly VnDay[], start: number, end: number): Bytes | null => {
  const inside = entries.filter((e) => e.t >= start && e.t < end);
  if (!inside.length) return null;
  return inside.reduce((s, e) => ({ rx: s.rx + e.rx, tx: s.tx + e.tx }), { rx: 0, tx: 0 });
};

async function fromVnstat(conn: RouterConnection, period: ReportPeriod, previous: ReportPeriod) {
  const wan = await getInterfaces(conn)
    .then((ifs) => pickWan(ifs)?.device)
    .catch(() => undefined);
  // vnstat keeps 30 days by default: whole months come from its monthly table.
  const [days, months] = await Promise.all([
    exec(conn, '/usr/bin/vnstat', ['--json', 'd', '62']),
    exec(conn, '/usr/bin/vnstat', ['--json', 'm', '3']),
  ]);
  const d = days === null ? null : parseVnstat(days, wan);
  if (!d) return null;
  const m = months === null ? null : parseVnstat(months, d.iface);
  const total = (p: ReportPeriod) =>
    p.kind === 'month' && m ? (sumIn(m.entries, p.start, p.end) ?? sumIn(d.entries, p.start, p.end)) : sumIn(d.entries, p.start, p.end);
  const current = total(period);
  if (!current) return null;
  return { total: current, previous: total(previous), days: d.entries };
}

// ---- the plugin ----

/** Pages through events of a range, at most `max`. */
async function allEvents(
  conn: RouterConnection,
  q: { start: number; end: number; types: AgentEventType[] },
  max = 5000,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for (let offset = 0; offset < max; offset += 1000) {
    const page = await agentEvents(conn, { ...q, limit: 1000, offset });
    out.push(...page.events);
    if (out.length >= page.count || page.events.length < 1000) break;
  }
  return out;
}

const DNS_PAGES = 3;

async function dnsRecords(conn: RouterConnection, start: number, end: number) {
  const records: DnsRecord[] = [];
  let count = 0;
  for (let page = 0; page < DNS_PAGES; page++) {
    const r = await agentDnsLog(conn, { start, end, limit: 1000, offset: page * 1000 });
    count = r.count;
    records.push(...r.records);
    if (records.length >= r.count || r.records.length < 1000) break;
  }
  return { records, truncated: count > records.length };
}

async function fromPlugin(
  conn: RouterConnection,
  info: AgentInfo,
  period: ReportPeriod,
  previous: ReportPeriod,
  until: number,
): Promise<TrafficReport> {
  const [summary, before, history, joined, presence, devices, dns] = await Promise.all([
    agentSummary(conn, { start: period.start, end: until, cls: 'internet', sort: 'total', limit: 500 }),
    agentSummary(conn, { start: previous.start, end: previous.end, cls: 'internet', limit: 1 }).catch(() => null),
    agentHistory(conn, { start: period.start, end: until, cls: 'internet', maxPoints: 1000 }),
    allEvents(conn, { start: period.start, end: until, types: ['device_new'] }),
    allEvents(conn, { start: period.start, end: until, types: ['device_online', 'device_offline'] }),
    getAgentDevices(conn).catch(() => []),
    info.dnsEnabled && info.capabilities.includes('dns')
      ? dnsRecords(conn, period.start, until).catch(() => null)
      : Promise.resolve(null),
  ]);
  const firstSeen = new Map(devices.map((d) => [d.mac, d.firstSeen]));
  const active = new Map(
    summary.devices.filter((d) => d.rx + d.tx > 0).map((d) => [d.mac, firstSeen.get(d.mac) ?? period.start]),
  );
  const empty = (b: { rx: number; tx: number; startExact: number } | null) =>
    !b || (b.rx === 0 && b.tx === 0 && b.startExact >= previous.end - 60);
  const dnsSince = dns?.records.reduce((m, r) => Math.min(m, r.ts), until) ?? until;
  return {
    period,
    previous,
    sources: ['plugin'],
    partial: until < period.end,
    until,
    total: { rx: summary.rx, tx: summary.tx },
    previousTotal: empty(before) ? null : { rx: before!.rx, tx: before!.tx },
    topDevices: busiest(summary.devices),
    deviceCount: summary.devices.filter((d) => d.rx + d.tx > 0).length,
    days: dailyTotals(history.points, period.start, until),
    newDevices: [...new Set(joined.filter((e) => e.mac).map((e) => e.mac!))],
    topDomains: dns ? topDomains(dns.records) : null,
    dnsSample: dns ? { records: dns.records.length, since: dnsSince, truncated: dns.truncated } : null,
    longestOnline: longest(onlineDurations(presence, period.start, until, active)),
    dataSince: summary.startExact > period.start + 60 ? summary.startExact : null,
  };
}

// ---- entry point ----

/**
 * The report for a period, from the best source the router has; null when it has none (the UI then offers
 * the plugin) or the period has not begun.
 */
export async function getTrafficReport(
  conn: RouterConnection,
  period: ReportPeriod,
  nowMs = Date.now(),
): Promise<TrafficReport | null> {
  const previous = shiftPeriod(period, -1);
  const until = Math.min(period.end, Math.floor(nowMs / 1000));
  if (until <= period.start) return null;
  const status = await getAgentStatus(conn).catch(() => null);
  if (status?.state === 'ok') return fromPlugin(conn, status.info, period, previous, until);

  const [nlbw, vn] = await Promise.all([
    fromNlbwmon(conn, period, previous).catch(() => null),
    fromVnstat(conn, period, previous).catch(() => null),
  ]);
  if (!nlbw && !vn) return null;
  const sum = (devices: readonly DeviceUsage[]) =>
    devices.reduce((s, d) => ({ rx: s.rx + d.rx, tx: s.tx + d.tx }), { rx: 0, tx: 0 });
  const known = nlbw?.before ? new Set(nlbw.before.map((d) => d.mac)) : null;
  return {
    period,
    previous,
    sources: [...(nlbw ? ['nlbwmon' as const] : []), ...(vn ? ['vnstat' as const] : [])],
    partial: until < period.end,
    until,
    total: vn?.total ?? (nlbw ? sum(nlbw.current) : null),
    previousTotal: vn ? vn.previous : nlbw?.before ? sum(nlbw.before) : null,
    topDevices: nlbw ? busiest(nlbw.current) : null,
    deviceCount: nlbw ? nlbw.current.filter((d) => d.rx + d.tx > 0).length : null,
    days: vn ? dailyTotals(vn.days, period.start, until) : null,
    newDevices: nlbw && known ? nlbw.current.filter((d) => !known.has(d.mac)).map((d) => d.mac) : null,
    topDomains: null,
    dnsSample: null,
    longestOnline: null,
    dataSince: null,
  };
}
