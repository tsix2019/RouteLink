import { FixtureConnection, ok } from '../../../test/fixture-connection';
import { DemoConnection } from '../connection/demo/connection';
import {
  cpuUsage,
  parseProcStat,
  readResources,
  ResourceTracker,
  type ProcStat,
  type ResourcePoint,
  type ResourceReading,
} from './resources';

const STAT = `cpu  4705 356 584 3699 23 23 0 0 0 0
cpu0 1393 280 284 1863 11 21 0 0 0 0
cpu1 3312 76 300 1836 12 2 0 0 0 0
intr 114930548 113199788 3 0 5 263 0 4 [... lots more numbers ...]
ctxt 1990473
btime 1062191376
`;

const times = (busy: number, idle: number) => ({ busy, total: busy + idle });
const stat = (busy: number, idle: number): ProcStat => ({ all: times(busy, idle), cores: [times(busy, idle)] });
const reading = (s: ProcStat | null, used = 400, statDenied = false): ResourceReading => ({
  load: [0.5, 0.4, 0.3],
  memory: { used, total: 1000 },
  stat: s,
  statDenied,
});

describe('parseProcStat', () => {
  it('reads the aggregate and per-core lines; idle and iowait are not busy', () => {
    const s = parseProcStat(STAT)!;
    expect(s.all).toEqual({ busy: 4705 + 356 + 584 + 23, total: 4705 + 356 + 584 + 3699 + 23 + 23 });
    expect(s.cores).toHaveLength(2);
    expect(s.cores[1]).toEqual({ busy: 3312 + 76 + 300 + 2, total: 3312 + 76 + 300 + 1836 + 12 + 2 });
  });

  it('returns null without a cpu line', () => {
    expect(parseProcStat('')).toBeNull();
    expect(parseProcStat('intr 1 2 3')).toBeNull();
  });
});

describe('cpuUsage', () => {
  it('is the busy share of the elapsed jiffies', () => {
    expect(cpuUsage(times(100, 900), times(130, 970))).toBeCloseTo(0.3);
  });

  it('is null when the counters reset (reboot) or did not move', () => {
    expect(cpuUsage(times(100_000, 900_000), times(50, 450))).toBeNull();
    expect(cpuUsage(times(100, 900), times(100, 900))).toBeNull();
  });
});

describe('ResourceTracker', () => {
  it('uses the first /proc/stat read as a baseline only', () => {
    const tr = new ResourceTracker();
    expect(tr.push(1_000, reading(stat(100, 900)))).toBeNull();
    expect(tr.series).toHaveLength(0);
    expect(tr.cpuAvailable).toBe(true);
    const p = tr.push(3_000, reading(stat(150, 1_050)))!;
    expect(p.cpu).toBeCloseTo(0.25);
    expect(p.cores[0]).toBeCloseTo(0.25);
    expect(p.memory).toBeCloseTo(0.4);
    expect(tr.series).toHaveLength(1);
  });

  it('starts a new baseline after a counter reset', () => {
    const tr = new ResourceTracker();
    tr.push(1_000, reading(stat(100_000, 900_000)));
    tr.push(3_000, reading(stat(100_100, 900_100)));
    expect(tr.push(5_000, reading(stat(10, 90)))).toBeNull(); // rebooted
    expect(tr.push(7_000, reading(stat(30, 170)))!.cpu).toBeCloseTo(0.2);
    expect(tr.series).toHaveLength(2);
  });

  it('records memory and load on every poll when /proc/stat is denied', () => {
    const tr = new ResourceTracker();
    const p = tr.push(1_000, reading(null, 250, true))!;
    expect(p).toMatchObject({ cpu: null, cores: [], memory: 0.25, load: [0.5, 0.4, 0.3] });
    tr.push(3_000, reading(null, 260, true));
    expect(tr.series).toHaveLength(2);
    expect(tr.cpuAvailable).toBe(false);
  });

  it('keeps memory and load unknown when the router leaves them out', () => {
    const tr = new ResourceTracker();
    const p = tr.push(1_000, { stat: null, statDenied: true })!;
    expect(p).toMatchObject({ cpu: null, memory: null });
    expect(p.memUsed).toBeUndefined();
    expect(p.load).toBeUndefined();
  });

  it('keeps the newest `capacity` points', () => {
    const tr = new ResourceTracker(3);
    for (let i = 0; i < 5; i++) tr.push(i * 1_000, reading(null, 100 * i, true));
    expect(tr.series.map((p) => p.memUsed)).toEqual([200, 300, 400]);
  });

  it('starts over after a long pause', () => {
    const tr = new ResourceTracker(60, 5_000);
    tr.push(1_000, reading(null, 100, true));
    tr.push(3_000, reading(null, 200, true));
    tr.push(60_000, reading(null, 300, true));
    expect(tr.series.map((p) => p.memUsed)).toEqual([300]);
  });

  it('seeds only an empty tracker', () => {
    const tr = new ResourceTracker(2);
    const point = (memUsed: number): ResourcePoint => ({
      t: 0,
      cpu: 0.1,
      cores: [],
      memory: 0.2,
      memUsed,
      memTotal: 5,
      load: [0, 0, 0],
    });
    tr.seed([point(0), point(1), point(2)]);
    expect(tr.series.map((p) => p.memUsed)).toEqual([1, 2]);
    tr.seed([point(9)]);
    expect(tr.series.map((p) => p.memUsed)).toEqual([1, 2]);
  });
});

describe('readResources', () => {
  it('falls back when the ACL denies /proc/stat (stock OpenWrt 24.10)', async () => {
    const r = await readResources(new FixtureConnection());
    expect(r.stat).toBeNull();
    expect(r.statDenied).toBe(true);
    expect(r.memory?.total).toBe(8187625472);
    expect(r.load?.[1]).toBeCloseTo(2560 / 65536);
  });

  it('passes on missing memory and load', async () => {
    const r = await readResources(new FixtureConnection().override('system.info', ok({ uptime: 5 })), false);
    expect(r.memory).toBeUndefined();
    expect(r.load).toBeUndefined();
  });

  it('does not ask for /proc/stat once it is known to be denied', async () => {
    const conn = new FixtureConnection();
    const batch = jest.spyOn(conn, 'batch');
    const r = await readResources(conn, false);
    expect(batch.mock.calls[0][0]).toHaveLength(1);
    expect(r.statDenied).toBe(false);
  });

  it('reads moving CPU and memory figures from the demo router', async () => {
    let t = 1_800_000_000_000;
    const conn = new DemoConnection(2026, () => t, 0);
    const tracker = new ResourceTracker();
    const memory: number[] = [];
    for (let i = 0; i < 10; i++) {
      tracker.push(t, await readResources(conn));
      t += 2_000;
    }
    tracker.series.forEach((p) => memory.push(p.memUsed!));
    expect(tracker.cpuAvailable).toBe(true);
    expect(tracker.series).toHaveLength(9);
    const cpu = tracker.series.map((p) => p.cpu!);
    expect(Math.min(...cpu)).toBeGreaterThan(0);
    expect(Math.max(...cpu)).toBeLessThan(1);
    expect(new Set(cpu.map((c) => c.toFixed(3))).size).toBeGreaterThan(1);
    expect(new Set(memory).size).toBeGreaterThan(1);
    expect(tracker.series[0].cores).toHaveLength(4);
  });
});
