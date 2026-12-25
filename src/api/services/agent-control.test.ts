import type { RouterConnection } from '../connection/types';
import { agentDnsSample } from './agent-control';

/** A plugin with `total` lookups, one per second going back from `end`. */
function fakeDns(total: number, end: number) {
  const calls: Record<string, unknown>[] = [];
  const conn = {
    call: jest.fn(async (_o: string, _m: string, p: Record<string, unknown>) => {
      calls.push(p);
      const offset = p.offset as number;
      const n = Math.max(0, Math.min(p.limit as number, total - offset));
      return {
        count: total,
        records: Array.from({ length: n }, (_, k) => ({
          ts: end - 1 - offset - k,
          mac: 'AA:BB:CC:DD:EE:FF',
          name: 'example.com',
          type: 'A',
          rcode: 'NOERROR',
          answers: [],
        })),
      };
    }),
  } as unknown as RouterConnection;
  return { conn, calls };
}

describe('agentDnsSample', () => {
  const end = 1_800_000_000;

  it('loads everything when it fits', async () => {
    const { conn, calls } = fakeDns(1500, end);
    const s = await agentDnsSample(conn, { start: end - 3600, end, q: 'example' });
    expect(s.count).toBe(1500);
    expect(s.records).toHaveLength(1500);
    expect(s.loadedFrom).toBe(end - 3600);
    expect(calls.map((c) => [c.offset, c.limit, c.q])).toEqual([
      [0, 1000, 'example'],
      [1000, 500, 'example'],
    ]);
  });

  it('stops at the maximum and says from when the records are complete', async () => {
    const { conn, calls } = fakeDns(9000, end);
    const s = await agentDnsSample(conn, { start: end - 86_400, end }, 2500);
    expect(s.records).toHaveLength(2500);
    expect(s.loadedFrom).toBe(end - 2500);
    expect(calls.map((c) => [c.offset, c.limit])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 500],
    ]);
    expect(calls[0]).not.toHaveProperty('mac');
  });

  it('makes one call for an empty range', async () => {
    const { conn, calls } = fakeDns(0, end);
    await expect(agentDnsSample(conn, { mac: 'AA:BB:CC:DD:EE:FF', start: end - 60, end })).resolves.toEqual({
      count: 0,
      records: [],
      loadedFrom: end - 60,
    });
    expect(calls).toHaveLength(1);
  });
});
