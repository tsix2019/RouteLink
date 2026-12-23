import { parseProcStat } from '../../services/resources';
import { createDemoResources, DEMO_MEM_TOTAL, demoProcStat, demoResourceHistory, tickDemoResources } from './resources';

it('prints a /proc/stat the service can parse, with one line per core', () => {
  const r = createDemoResources(3_600);
  const s = parseProcStat(demoProcStat(r))!;
  expect(s.cores).toHaveLength(4);
  expect(s.all.total).toBe(s.cores.reduce((a, c) => a + c.total, 0));
  expect(s.all.busy / s.all.total).toBeGreaterThan(0);
});

it('keeps counters monotonic while CPU and memory move within bounds', () => {
  const r = createDemoResources(3_600);
  const usage = new Set<string>();
  const memory = new Set<number>();
  let last = parseProcStat(demoProcStat(r))!.all;
  for (let i = 0; i < 100; i++) {
    tickDemoResources(r, 2, 0.4);
    const now = parseProcStat(demoProcStat(r))!.all;
    expect(now.busy).toBeGreaterThanOrEqual(last.busy);
    expect(now.total).toBeGreaterThan(last.total);
    expect(Math.min(...r.usage)).toBeGreaterThan(0);
    expect(Math.max(...r.usage)).toBeLessThan(1);
    expect(r.memUsed).toBeGreaterThanOrEqual(340_000_000);
    expect(r.memUsed).toBeLessThanOrEqual(520_000_000);
    usage.add(r.usage[0].toFixed(3));
    memory.add(Math.round(r.memUsed));
    last = now;
  }
  expect(usage.size).toBeGreaterThan(10);
  expect(memory.size).toBeGreaterThan(10);
});

it('makes a minute of history ending before now', () => {
  const h = demoResourceHistory(59, 2_000, 100_000);
  expect(h).toHaveLength(59);
  expect(h[h.length - 1].t).toBe(98_000);
  h.forEach((p) => {
    expect(p.cpu).toBeGreaterThan(0);
    expect(p.cpu).toBeLessThan(1);
    expect(p.memTotal).toBe(DEMO_MEM_TOTAL);
    expect(p.cores).toHaveLength(4);
  });
});
