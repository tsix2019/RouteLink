import type { RouterConnection } from '../connection/types';
import { parseSystem } from './system';

/** Jiffies a CPU (or all of them) spent busy, and in total, since boot. */
export interface CpuTimes {
  busy: number;
  total: number;
}

export interface ProcStat {
  /** The aggregate `cpu` line. */
  all: CpuTimes;
  /** `cpu0`, `cpu1`, ... in order. */
  cores: CpuTimes[];
}

/**
 * Parses the `cpu` lines of /proc/stat. Fields: user nice system idle iowait irq softirq steal (guest time
 * is already counted in user, so it is left out). Idle and iowait count as not busy.
 */
export function parseProcStat(text: string): ProcStat | null {
  let all: CpuTimes | undefined;
  const cores: CpuTimes[] = [];
  for (const line of text.split('\n')) {
    const m = /^cpu(\d*)\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    const f = m[2].split(/\s+/).slice(0, 8).map(Number);
    if (f.length < 4 || f.some((n) => !Number.isFinite(n))) continue;
    const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = f;
    const busy = user + nice + system + irq + softirq + steal;
    const times = { busy, total: busy + idle + iowait };
    if (m[1] === '') all = times;
    else cores[Number(m[1])] = times;
  }
  return all ? { all, cores: cores.filter(Boolean) } : null;
}

/** Busy share 0..1 between two readings; null when the counters went backwards (reboot) or did not move. */
export function cpuUsage(prev: CpuTimes, next: CpuTimes): number | null {
  const total = next.total - prev.total;
  const busy = next.busy - prev.busy;
  if (total <= 0 || busy < 0) return null;
  return Math.min(1, Math.max(0, busy / total));
}

export interface ResourceReading {
  /** Already divided by 65536; unset when the router did not report it. */
  load?: [number, number, number];
  /** Bytes; unset when the router did not report it. */
  memory?: { used: number; total: number };
  /** null: /proc/stat was not read (not asked for, or denied by the ACL). */
  stat: ProcStat | null;
  /** The router refused /proc/stat; callers stop asking. */
  statDenied: boolean;
}

/**
 * Load and memory from `system info`, plus /proc/stat for CPU usage when `withStat`. Stock LuCI ACLs
 * (23.05–25.12) do not grant /proc/stat; the RouteLink plugin ACL (openwrt/routelinkd/files/routelink.acl.json)
 * does. Without the plugin this ends with `statDenied` after the first call.
 */
export async function readResources(conn: RouterConnection, withStat = true): Promise<ResourceReading> {
  const [info, stat] = await conn.batch([
    { object: 'system', method: 'info' },
    ...(withStat ? [{ object: 'file', method: 'read', params: { path: '/proc/stat' } }] : []),
  ]);
  if (!info.ok) throw info.error;
  const s = parseSystem({}, info.data as Parameters<typeof parseSystem>[1]);
  const parsed = stat?.ok ? parseProcStat((stat.data as { data?: string }).data ?? '') : null;
  return {
    load: s.load,
    memory: s.memory && { used: s.memory.used, total: s.memory.total },
    stat: parsed,
    statDenied: withStat && !parsed,
  };
}

export interface ResourcePoint {
  /** ms epoch. */
  t: number;
  /** CPU busy share 0..1; null without /proc/stat (or on the first sample after a counter reset). */
  cpu: number | null;
  /** Per-core busy shares, same order as cpu0, cpu1, ... */
  cores: (number | null)[];
  /** Memory used share 0..1; null when the router did not report memory. */
  memory: number | null;
  memUsed?: number;
  memTotal?: number;
  load?: [number, number, number];
}

/**
 * Rolling resource history for one router; CPU usage comes from the delta between successive /proc/stat
 * reads. With /proc/stat, the first read (and the first after a counter reset) is only a baseline and adds no
 * point. A pause longer than `maxGapMs` (the screen was left) starts the history over instead of drawing
 * two distant samples next to each other.
 */
export class ResourceTracker {
  private prev?: { t: number; stat: ProcStat | null };
  private readonly points: ResourcePoint[] = [];
  /** null until the first read: whether /proc/stat is readable on this router. */
  cpuAvailable: boolean | null = null;

  constructor(
    private readonly capacity = 60,
    private readonly maxGapMs = Infinity,
  ) {}

  push(t: number, r: ResourceReading): ResourcePoint | null {
    if (r.statDenied) this.cpuAvailable = false;
    else if (r.stat) this.cpuAvailable = true;
    const last = this.points[this.points.length - 1]?.t ?? this.prev?.t;
    if (last !== undefined && t - last > this.maxGapMs) {
      this.points.length = 0;
      this.prev = undefined;
    }
    const prev = this.prev?.stat;
    this.prev = { t, stat: r.stat };
    let cpu: number | null = null;
    let cores: (number | null)[] = [];
    if (r.stat) {
      cpu = prev ? cpuUsage(prev.all, r.stat.all) : null;
      if (cpu === null) return null; // baseline only
      cores = r.stat.cores.map((c, i) => (prev?.cores[i] ? cpuUsage(prev.cores[i], c) : null));
    }
    const point: ResourcePoint = {
      t,
      cpu,
      cores,
      memory: r.memory ? Math.min(1, r.memory.used / r.memory.total) : null,
      memUsed: r.memory?.used,
      memTotal: r.memory?.total,
      load: r.load,
    };
    this.points.push(point);
    if (this.points.length > this.capacity) this.points.shift();
    return point;
  }

  get series(): readonly ResourcePoint[] {
    return this.points;
  }

  reset(): void {
    this.prev = undefined;
    this.points.length = 0;
    this.cpuAvailable = null;
  }

  /** Starts an empty tracker with earlier points (the demo router's made-up history). */
  seed(points: readonly ResourcePoint[]): void {
    if (this.points.length || this.prev) return;
    this.points.push(...points.slice(-this.capacity));
  }
}
