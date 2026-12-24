import { DemoConnection } from '../connection/demo/connection';
import {
  busiest,
  change,
  dailyTotals,
  getTrafficReport,
  lastCompleted,
  localDate,
  longest,
  onlineDurations,
  parseNlbw,
  parseNlbwPeriods,
  parsePeriodKey,
  parseVnstat,
  periodKey,
  periodOf,
  shiftPeriod,
  topDomains,
} from './traffic-report';

// Tests run in Asia/Shanghai (jest config).
const at = (y: number, m: number, d: number, h = 0) => Math.floor(new Date(y, m - 1, d, h).getTime() / 1000);
const NOW = new Date(2026, 11, 24, 15, 30).getTime();

describe('report periods', () => {
  it('finds the calendar month and the Monday-first week', () => {
    expect(periodOf('month', new Date(2026, 11, 24))).toEqual({
      kind: 'month',
      start: at(2026, 12, 1),
      end: at(2027, 1, 1),
    });
    // 2026-12-24 is a Thursday; a Sunday still belongs to the week that began the Monday before.
    expect(periodOf('week', new Date(2026, 11, 24))).toEqual({ kind: 'week', start: at(2026, 12, 21), end: at(2026, 12, 28) });
    expect(periodOf('week', new Date(2026, 11, 27, 23))).toEqual(periodOf('week', new Date(2026, 11, 21)));
  });

  it('steps back over year ends and keys periods by their first day', () => {
    const jan = periodOf('month', new Date(2027, 0, 9));
    expect(shiftPeriod(jan, -1)).toEqual(periodOf('month', new Date(2026, 11, 1)));
    expect(lastCompleted('month', new Date(2027, 0, 1, 0, 5))).toEqual(shiftPeriod(jan, -1));
    expect(lastCompleted('week', new Date(2026, 11, 28, 8)).start).toBe(at(2026, 12, 21));
    expect(periodKey(jan)).toBe('month:2027-01-01');
    expect(parsePeriodKey('month:2027-01-01')).toEqual(jan);
    expect(parsePeriodKey('week:2026-12-24')).toEqual(periodOf('week', new Date(2026, 11, 21)));
    expect(parsePeriodKey('year:2026-01-01')).toBeNull();
    expect(parsePeriodKey(undefined)).toBeNull();
    expect(localDate(at(2026, 3, 5))).toBe('2026-03-05');
  });
});

describe('report calculations', () => {
  it('compares with the previous period only when there was something', () => {
    expect(change({ rx: 90, tx: 20 }, { rx: 80, tx: 20 })).toBeCloseTo(0.1);
    expect(change({ rx: 50, tx: 0 }, { rx: 100, tx: 0 })).toBeCloseTo(-0.5);
    expect(change({ rx: 1, tx: 1 }, { rx: 0, tx: 0 })).toBeNull();
    expect(change({ rx: 1, tx: 1 }, null)).toBeNull();
  });

  it('ranks devices by download plus upload and drops idle ones', () => {
    const devices = [
      { mac: 'A', rx: 10, tx: 1 },
      { mac: 'B', rx: 3, tx: 30 },
      { mac: 'C', rx: 0, tx: 0 },
      { mac: 'D', rx: 5, tx: 0 },
    ];
    expect(busiest(devices, 2).map((d) => d.mac)).toEqual(['B', 'A']);
    expect(busiest(devices).map((d) => d.mac)).toEqual(['B', 'A', 'D']);
  });

  it('sums hourly points per local day and keeps days without data empty', () => {
    const start = at(2026, 12, 1);
    const points = [
      { t: at(2026, 12, 1, 0), rx: 10, tx: 1 },
      { t: at(2026, 12, 1, 23), rx: 5, tx: 2 },
      { t: at(2026, 12, 3, 12), rx: 7, tx: null },
      { t: at(2026, 11, 30, 23), rx: 999, tx: 999 },
    ];
    expect(dailyTotals(points, start, at(2026, 12, 4))).toEqual([
      { t: at(2026, 12, 1), rx: 15, tx: 3 },
      { t: at(2026, 12, 2), rx: null, tx: null },
      { t: at(2026, 12, 3), rx: 7, tx: null },
    ]);
    // A month in progress has a bar for today, none for the days to come.
    expect(dailyTotals([], start, at(2026, 12, 24, 15))).toHaveLength(24);
  });

  it('adds up online time from online and offline events', () => {
    const start = 1000;
    const end = 2000;
    const events = [
      // Online from the start (its first event is going offline), back for the last 300 s.
      { ts: 1200, type: 'device_offline', mac: 'A' },
      { ts: 1700, type: 'device_online', mac: 'A' },
      // Came online during the range and left.
      { ts: 1100, type: 'device_online', mac: 'B' },
      { ts: 1150, type: 'device_offline', mac: 'B' },
      { ts: 1500, type: 'wifi_connect', mac: 'B' },
      { ts: 2500, type: 'device_offline', mac: 'B' },
    ];
    const active = new Map([
      ['A', 0],
      // No events: online all along, but only seen first at 1600.
      ['C', 1600],
    ]);
    const d = onlineDurations(events, start, end, active);
    expect(Object.fromEntries(d)).toEqual({ A: 500, B: 50, C: 400 });
    expect(longest(d, 2)).toEqual([
      { mac: 'A', seconds: 500 },
      { mac: 'C', seconds: 400 },
    ]);
  });

  it('counts the most looked-up names, ignoring case, root dots and reverse lookups', () => {
    const r = (name: string, type = 'A') => ({ name, type });
    expect(
      topDomains(
        [r('Netflix.com'), r('netflix.com.', 'AAAA'), r('apple.com'), r('1.1.168.192.in-addr.arpa', 'PTR'), r('b.cn'), r('a.cn')],
        3,
      ),
    ).toEqual([
      { name: 'netflix.com', count: 2 },
      { name: 'a.cn', count: 1 },
      { name: 'apple.com', count: 1 },
    ]);
  });
});

describe('nlbwmon and vnstat output', () => {
  it('reads nlbwmon periods and per-MAC totals by column name', () => {
    expect(parseNlbwPeriods('{ "periods": [ "2026-11-01", "2026-12-01", "junk" ] }')).toEqual(['2026-11-01', '2026-12-01']);
    expect(parseNlbwPeriods('not json')).toEqual([]);
    const raw = JSON.stringify({
      columns: ['tx_bytes', 'mac', 'rx_bytes', 'conns'],
      data: [
        [10, 'aa:bb:cc:00:00:01', 100, 3],
        [5, 'aa:bb:cc:00:00:01', 50, 1],
        [1, '00:00:00:00:00:00', 1, 1],
        'junk',
      ],
    });
    expect(parseNlbw(raw)).toEqual([{ mac: 'AA:BB:CC:00:00:01', rx: 150, tx: 15 }]);
    expect(parseNlbw('{"columns":["mac"],"data":[]}')).toEqual([]);
  });

  it('reads vnstat days of the WAN device, else of the busiest interface', () => {
    const iface = (name: string, total: number, day: number) => ({
      name,
      traffic: { total: { rx: total, tx: 0 }, day: [{ date: { year: 2026, month: 12, day: 2 }, rx: day, tx: 1 }] },
    });
    const raw = JSON.stringify({ interfaces: [iface('br-lan', 10, 1), iface('pppoe-wan', 5, 2)] });
    expect(parseVnstat(raw, 'pppoe-wan')).toEqual({ iface: 'pppoe-wan', entries: [{ t: at(2026, 12, 2), rx: 2, tx: 1 }] });
    expect(parseVnstat(raw)?.iface).toBe('br-lan');
    expect(parseVnstat('{}')).toBeNull();
  });
});

describe('getTrafficReport', () => {
  // The demo plugin computes a month of traffic from its model: slow under coverage.
  jest.setTimeout(60_000);
  const demo = () => new DemoConnection(7, () => NOW, 0);

  it('builds the month so far from the demo plugin', async () => {
    const conn = demo();
    const r = (await getTrafficReport(conn, periodOf('month', new Date(NOW)), NOW))!;
    expect(r.sources).toEqual(['plugin']);
    expect(r.partial).toBe(true);
    expect(r.days).toHaveLength(24);
    expect(r.days!.every((d) => d.rx! > 0)).toBe(true);
    // The bars add up to the total (the plugin's summary equals the sum of its history).
    const sum = r.days!.reduce((s, d) => s + d.rx!, 0);
    expect(Math.abs(sum - r.total!.rx) / r.total!.rx).toBeLessThan(0.001);
    expect(r.topDevices).toHaveLength(5);
    expect(r.topDevices![0].rx + r.topDevices![0].tx).toBeGreaterThanOrEqual(r.topDevices![1].rx + r.topDevices![1].tx);
    expect(r.previousTotal!.rx).toBeGreaterThan(0);
    expect(r.longestOnline!.length).toBeGreaterThan(0);
    // The demo plugin logs DNS: the most looked-up names of the lookups it still has.
    expect(r.topDomains).toHaveLength(5);
    expect(r.dnsSample!.records).toBe(3000);
    expect(r.dnsSample!.truncated).toBe(true);
  });

  it('leaves the domains out while DNS logging is off', async () => {
    const conn = demo();
    conn.state.uci.routelink.dns.enabled = '0';
    const r = (await getTrafficReport(conn, periodOf('week', new Date(NOW)), NOW))!;
    expect(r.topDomains).toBeNull();
    expect(r.dnsSample).toBeNull();
  });

  it('falls back to nlbwmon and vnstat without the plugin, and gives up without either', async () => {
    const conn = demo();
    conn.state.agent.installed = false;
    const month = lastCompleted('month', new Date(NOW));
    await expect(getTrafficReport(conn, month, NOW)).resolves.toBeNull();

    conn.state.packages.installed.set('nlbwmon', false);
    const nlbw = (await getTrafficReport(conn, month, NOW))!;
    expect(nlbw.sources).toEqual(['nlbwmon']);
    expect(nlbw.partial).toBe(false);
    expect(nlbw.topDevices).toHaveLength(5);
    expect(nlbw.days).toBeNull();
    expect(nlbw.newDevices).toEqual([]);
    expect(change(nlbw.total, nlbw.previousTotal)).not.toBeNull();

    conn.state.packages.installed.set('vnstat2', false);
    const both = (await getTrafficReport(conn, month, NOW))!;
    expect(both.sources).toEqual(['nlbwmon', 'vnstat']);
    expect(both.days).toHaveLength(30);
    // vnstat counts the WAN interface: a little more than the devices' sum.
    expect(both.total!.rx).toBeGreaterThan(nlbw.total!.rx);
  });

  it('has nothing for a period that has not begun', async () => {
    await expect(getTrafficReport(demo(), periodOf('month', new Date(2027, 1, 1)), NOW)).resolves.toBeNull();
  });
});
