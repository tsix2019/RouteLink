/**
 * Contract for plugin 1.2.0's traffic anomalies: the demo router reports the module and one severe traffic
 * spike of the desktop yesterday evening. Add each new service call here.
 */
import { agentEvents, agentHistory, getAgentDevices, getAgentStatus } from '../../services/agent';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const now = NOW / 1000;
const demo = () => new DemoConnection(2026, () => NOW, 0);

describe('demo plugin: traffic anomalies', () => {
  it('reports the anomaly module', async () => {
    await expect(getAgentStatus(demo())).resolves.toMatchObject({
      info: {
        capabilities: expect.arrayContaining(['anomaly']),
        modules: expect.arrayContaining(['anomaly']),
      },
    });
  });

  it('has one severe traffic spike of the desktop', async () => {
    const conn = demo();
    const e = await agentEvents(conn, {
      start: now - 3 * 86_400,
      end: now,
      types: ['traffic_spike', 'upload_high', 'conns_high'],
    });
    expect(e.events).toEqual([expect.objectContaining({ type: 'traffic_spike', value: 1_288_490_189, severe: true })]);
    const desk = (await getAgentDevices(conn)).find((d) => d.hostname === 'Desk-PC')!;
    expect(e.events[0].mac).toBe(desk.mac);
    const mine = await agentEvents(conn, { start: now - 3 * 86_400, end: now, mac: desk.mac, types: ['traffic_spike'] });
    expect(mine.count).toBe(1);
    // the chart agrees with the event: the desktop's download over the spike's 15 minutes is about 1.2 GB
    const hist = await agentHistory(conn, { start: e.events[0].ts, end: e.events[0].ts + 900, mac: desk.mac });
    const rx = hist.points.reduce((sum, p) => sum + (p.rx ?? 0), 0);
    expect(rx).toBeGreaterThanOrEqual(1_000_000_000);
    // every other event still has no severity
    const all = await agentEvents(conn, { start: now - 86_400, end: now, limit: 1000 });
    expect(all.events.filter((x) => x.severe !== undefined).every((x) => x.type === 'traffic_spike')).toBe(true);
  });
});
