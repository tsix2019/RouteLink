import { DemoConnection } from '@/api/connection/demo/connection';
import type { BulkTransfer, RouterConnection } from '@/api/connection/types';
import type { UbusCall, UbusResult } from '@/api/ubus/types';

import { compareLanWan, runLanSpeedtest } from './lan-speed';

/** A router on a fake clock: 3 ms round trips, 200 Mbit/s down per stream, 100 Mbit/s up per stream. */
function fakeRouter(o: { uploadAllowed?: boolean } = {}) {
  let now = 0;
  const uploads: number[] = [];
  const bulk: BulkTransfer = {
    probe: async () => {
      now += 3;
    },
    download: async (_path, onBytes) => {
      for (let i = 0; i < 4; i++) {
        now += 1;
        onBytes(25_000); // 25 kB per ms = 200 Mbit/s
      }
    },
    upload: async (_target, data) => {
      now += (data.length * 8) / 100e3; // ms at 100 Mbit/s
      uploads.push(data.length);
    },
  };
  const conn = {
    routerId: 'r',
    kind: 'live',
    bulk,
    call: async () => ({}),
    ping: async () => true,
    batch: async (calls: UbusCall[]): Promise<UbusResult[]> =>
      calls.map((c) => ({
        ok: true,
        data: { access: o.uploadAllowed !== false || (c.params as { scope: string }).scope !== 'file' },
      })),
  } as unknown as RouterConnection;
  return { conn, uploads, now: () => now };
}

describe('runLanSpeedtest', () => {
  it('measures latency, download and upload with curves and peaks, then empties the upload file', async () => {
    const r = fakeRouter();
    const points = { download: 0, upload: 0 };
    const phases = new Set<string>();
    const result = await runLanSpeedtest(r.conn, {
      durationMs: 2_000,
      downStreams: 1,
      upStreams: 1,
      chunkBytes: 250_000,
      now: r.now,
      onProgress: (p) => phases.add(p),
      onSample: (dir) => points[dir]++,
    });
    expect(result.error).toBeUndefined();
    expect(result.latencyMs).toBe(3);
    expect(result.downBps! / 1e6).toBeCloseTo(200, 0);
    expect(result.upBps! / 1e6).toBeCloseTo(100, 0);
    expect(result.downPeakBps!).toBeGreaterThanOrEqual(result.downBps! * 0.99);
    expect(result.upPeakBps).not.toBeNull();
    expect([...phases]).toEqual(['latency', 'download', 'upload']);
    expect(points.download).toBeGreaterThan(5);
    expect(points.upload).toBeGreaterThan(5);
    expect(r.uploads.at(-1)).toBe(0);
    expect(r.uploads.slice(0, -1).every((n) => n === 250_000)).toBe(true);
  });

  it('measures only the download when the login may not write the upload file', async () => {
    const r = fakeRouter({ uploadAllowed: false });
    const result = await runLanSpeedtest(r.conn, { durationMs: 2_000, now: r.now });
    expect(result.downBps).toBeGreaterThan(0);
    expect(result.upBps).toBeNull();
    expect(result.uploadSkipped).toBe(true);
    expect(r.uploads).toEqual([]);
  });

  it('reports a connection without a bulk transport', async () => {
    const conn = { ...fakeRouter().conn, bulk: undefined } as RouterConnection;
    const result = await runLanSpeedtest(conn, { durationMs: 1_000 });
    expect(result.error).toMatch(/bulk transport/);
    expect(result.downBps).toBeNull();
  });

  it('stops when aborted and still clears the upload file', async () => {
    const r = fakeRouter();
    const controller = new AbortController();
    const result = await runLanSpeedtest(r.conn, {
      durationMs: 2_000,
      now: r.now,
      signal: controller.signal,
      onProgress: (phase) => phase === 'upload' && controller.abort(),
    });
    expect(result.downBps).toBeGreaterThan(0);
    expect(r.uploads.at(-1)).toBe(0);
  });

  it('runs against the demo router in (fake) real time', async () => {
    jest.useFakeTimers();
    try {
      const conn = new DemoConnection(2026, Date.now, 0);
      const run = runLanSpeedtest(conn, { durationMs: 3_000 });
      await jest.advanceTimersByTimeAsync(10_000);
      const result = await run;
      expect(result.error).toBeUndefined();
      expect(result.downBps! / 1e6).toBeGreaterThan(380);
      expect(result.downBps! / 1e6).toBeLessThan(580);
      expect(result.upBps! / 1e6).toBeGreaterThan(240);
      expect(result.upBps! / 1e6).toBeLessThan(400);
      expect(result.latencyMs).toBeLessThan(10);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('compareLanWan', () => {
  it('tells the Wi-Fi from the broadband', () => {
    expect(compareLanWan(400e6, 380e6)).toBe('wifi');
    expect(compareLanWan(400e6, 100e6)).toBe('broadband');
    expect(compareLanWan(200e6, 300e6)).toBe('router');
  });
});
