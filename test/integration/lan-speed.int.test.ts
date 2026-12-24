import { detectCapabilities } from '../../src/api/capabilities';
import { lanUploadTarget } from '../../src/api/services/lan-speed';
import { runLanSpeedtest } from '../../src/features/diagnostics/lan-speed';
import { connect } from './router';

describe('LAN speed test', () => {
  it('is offered by a stock LuCI install', async () => {
    const { conn } = connect();
    const caps = await detectCapabilities(conn);
    expect(caps['diagnostics.lanSpeed']).toEqual({ status: 'ok' });
    expect(caps['diagnostics.lanSpeed.upload']).toEqual({ status: 'ok' });
    expect(await lanUploadTarget(conn)).toMatch(/^\/tmp\/upload\.(ipk|apk)$/);
  });

  it('measures both directions against the router and leaves no test data behind', async () => {
    const { conn } = connect();
    const points = { download: 0, upload: 0 };
    const r = await runLanSpeedtest(conn, { durationMs: 3_000, onSample: (dir) => points[dir]++ });
    expect(r.error).toBeUndefined();
    console.log(`LAN test: ↓ ${r.downBps! / 1e6} (peak ${r.downPeakBps! / 1e6}) ↑ ${r.upBps! / 1e6} Mbit/s, ${r.latencyMs} ms`);
    expect(r.latencyMs).not.toBeNull();
    expect(r.downBps).toBeGreaterThan(1e6);
    expect(r.upBps).toBeGreaterThan(1e6);
    expect(r.downPeakBps).toBeGreaterThanOrEqual(r.downBps! * 0.5);
    expect(points.download).toBeGreaterThan(3);
    expect(points.upload).toBeGreaterThan(3);
    // The closing empty upload leaves an empty file, or none at all.
    const target = (await lanUploadTarget(conn))!;
    const stat = await conn.call<{ size: number }>('file', 'stat', { path: target }).catch(() => ({ size: 0 }));
    expect(stat.size).toBe(0);
  });
});
