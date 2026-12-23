import type { ResourcePoint } from '../../services/resources';
import { createRandom, type Random } from './random';

/** The demo router's CPU and memory: per-core jiffy counters for /proc/stat and a wandering memory use. */
export interface DemoResources {
  /** Own generator, so adding this did not change the sequence the rest of the demo draws from. */
  rng: Random;
  /** Current busy share per core, 0..1. */
  usage: number[];
  /** Cumulative jiffies (USER_HZ = 100) per core. */
  busy: number[];
  idle: number[];
  /** Bytes. */
  memUsed: number;
}

export const DEMO_MEM_TOTAL = 1_048_576_000;
const CORES = 4;
const HZ = 100;

export function createDemoResources(uptimeSec: number, seed = 11): DemoResources {
  const usage = [0.12, 0.08, 0.1, 0.06];
  return {
    rng: createRandom(seed),
    usage,
    // Since boot at roughly the same shares.
    busy: usage.map((u) => Math.round(uptimeSec * HZ * u)),
    idle: usage.map((u) => Math.round(uptimeSec * HZ * (1 - u))),
    memUsed: 408_000_000,
  };
}

/** Advances by `dt` seconds; `load1` pulls the cores towards the simulated load average. */
export function tickDemoResources(r: DemoResources, dt: number, load1: number): void {
  if (dt <= 0) return;
  const target = Math.min(0.9, load1 / CORES + 0.04);
  r.usage = r.usage.map((u, i) => {
    const spike = r.rng.next() < 0.04 ? 0.35 + r.rng.next() * 0.4 : 0;
    const next = u + (target - u) * 0.35 + (r.rng.next() - 0.5) * (0.1 + i * 0.02) + spike;
    return Math.max(0.01, Math.min(0.98, next));
  });
  r.usage.forEach((u, i) => {
    const jiffies = dt * HZ;
    r.busy[i] += Math.round(jiffies * u);
    r.idle[i] += Math.round(jiffies * (1 - u));
  });
  const mean = 410_000_000;
  r.memUsed = Math.max(
    340_000_000,
    Math.min(520_000_000, r.memUsed + (mean - r.memUsed) * 0.2 + (r.rng.next() - 0.5) * 24_000_000),
  );
}

/**
 * /proc/stat as the kernel prints it: user nice system idle iowait irq softirq steal guest guest_nice.
 * Busy time is split between user, system and softirq.
 */
export function demoProcStat(r: DemoResources): string {
  const line = (name: string, busy: number, idle: number) => {
    const user = Math.round(busy * 0.6);
    const system = Math.round(busy * 0.3);
    const softirq = busy - user - system;
    return `${name} ${user} 0 ${system} ${idle} 0 0 ${softirq} 0 0 0`;
  };
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return [
    line('cpu ', sum(r.busy), sum(r.idle)),
    ...r.busy.map((b, i) => line(`cpu${i}`, b, r.idle[i])),
    'intr 0',
    'ctxt 0',
    'btime 0',
    'processes 0',
    'procs_running 1',
    'procs_blocked 0',
    '',
  ].join('\n');
}

/**
 * A minute of believable resource history for the demo router, so its charts are not empty on first look
 * (the same simulation the live demo runs, on its own seed).
 */
export function demoResourceHistory(count: number, intervalMs: number, end: number, seed = 5): ResourcePoint[] {
  const r = createDemoResources(0, seed);
  const loadRng = createRandom(seed + 1);
  let load: [number, number, number] = [0.3, 0.26, 0.21];
  return Array.from({ length: count }, (_, i) => {
    load = load.map((l, k) => Math.max(0.02, Math.min(3, l + (loadRng.next() - 0.5) * (0.12 / (k + 1))))) as [
      number,
      number,
      number,
    ];
    tickDemoResources(r, intervalMs / 1000, load[0]);
    return {
      t: end - (count - i) * intervalMs,
      cpu: r.usage.reduce((a, b) => a + b, 0) / r.usage.length,
      cores: [...r.usage],
      memory: r.memUsed / DEMO_MEM_TOTAL,
      memUsed: r.memUsed,
      memTotal: DEMO_MEM_TOTAL,
      load,
    };
  });
}
