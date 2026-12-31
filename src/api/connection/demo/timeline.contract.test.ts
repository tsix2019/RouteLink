/**
 * Contract for the unified timeline (design E): the demo plugin's events and outages fill the timeline's
 * groups, and the printer's evening dropouts come out as one merged row.
 */
import { buildRows, dayRange, toItems } from '../../../features/timeline/model';
import { getTimeline } from '../../services/timeline';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const now = NOW / 1000;
const demo = () => new DemoConnection(2026, () => NOW, 0);
const printerOf = (conn: DemoConnection) => conn.state.devices.find((d) => d.hostname === 'HP-LaserJet')!;

describe('demo plugin: timeline', () => {
  it('has presence, Wi-Fi and WAN rows over a week', async () => {
    const t = await getTimeline(demo(), { start: now - 7 * 86_400, end: now, outages: true });
    expect(t.truncated).toBe(false);
    expect(t.outages.length).toBeGreaterThan(0);
    const groups = new Set(buildRows(toItems(t.events, t.outages)).map((r) => r.group));
    expect([...groups]).toEqual(expect.arrayContaining(['presence', 'wifi', 'wan']));
  });

  it("merges the printer's evening dropouts into one row", async () => {
    const conn = demo();
    const { start, end } = dayRange(1, new Date(NOW));
    const t = await getTimeline(conn, { start, end, outages: true });
    const row = buildRows(toItems(t.events, t.outages)).find(
      (r) => r.mac === printerOf(conn).mac && r.group === 'presence',
    )!;
    expect(row.items).toHaveLength(6);
    expect(row.types).toEqual(['device_online', 'device_offline']);
    expect(new Date(row.first * 1000).getHours()).toBe(19);
    expect(row.ts - row.first).toBe(660);
  });

  it("serves one device's events with the mac filter and no outages", async () => {
    const conn = demo();
    const mac = printerOf(conn).mac;
    const t = await getTimeline(conn, { start: now - 3 * 86_400, end: now, mac, outages: true });
    expect(t.events.length).toBeGreaterThanOrEqual(12);
    expect(t.events.every((e) => e.mac === mac)).toBe(true);
    expect(t.outages).toEqual([]);
  });
});
