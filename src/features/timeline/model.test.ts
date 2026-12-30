import type { AgentEvent } from '@/api/services/agent';
import type { Outage } from '@/api/services/agent-diag';

import { buildRows, dayRange, filterItems, groupOf, MERGE_GAP, recentRange, toItems } from './model';

const A = 'AA:BB:CC:00:00:01';
const B = 'AA:BB:CC:00:00:02';
const ev = (ts: number, type: string, mac?: string, extra: Partial<AgentEvent> = {}): AgentEvent => ({
  ts,
  type,
  mac,
  ...extra,
});
const outage = (start: number, end: number, cause: Outage['cause']): Outage => ({
  start,
  end,
  duration: end - start,
  cause,
  ongoing: false,
});

describe('groupOf', () => {
  it('puts every shown type in its group, including the plugin 1.2.0 types', () => {
    expect(groupOf('device_new')).toBe('presence');
    expect(groupOf('device_offline')).toBe('presence');
    expect(groupOf('wifi_connect')).toBe('wifi');
    expect(groupOf('wan_up')).toBe('wan');
    expect(groupOf('wan_address')).toBe('wan');
    expect(groupOf('quota_exceeded')).toBe('limits');
    expect(groupOf('traffic_spike')).toBe('anomaly');
    expect(groupOf('upload_high')).toBe('anomaly');
    expect(groupOf('conns_high')).toBe('anomaly');
    expect(groupOf('time_jump')).toBe('system');
  });

  it('hides the debugging type and anything unknown', () => {
    expect(groupOf('limit_applied')).toBeNull();
    expect(groupOf('unknown')).toBeNull();
    expect(groupOf('toString')).toBeNull();
  });
});

describe('toItems', () => {
  it('drops hidden types and keeps values and severity, newest first', () => {
    expect(
      toItems([
        ev(100, 'device_online', A),
        ev(300, 'traffic_spike', A, { value: 9e8, severe: true }),
        ev(200, 'limit_applied'),
        ev(250, 'something_new'),
      ]),
    ).toEqual([
      { ts: 300, type: 'traffic_spike', group: 'anomaly', mac: A, value: 9e8, severe: true },
      { ts: 100, type: 'device_online', group: 'presence', mac: A },
    ]);
  });

  it('turns outages into items and folds the WAN events of a line drop into them', () => {
    expect(
      toItems(
        [ev(1000, 'wan_down'), ev(1025, 'wan_up'), ev(5000, 'wan_down'), ev(5600, 'wan_up')],
        [outage(990, 1030, 'redial'), outage(3000, 3100, 'upstream')],
      ),
    ).toEqual([
      { ts: 5600, type: 'wan_up', group: 'wan' },
      { ts: 5000, type: 'wan_down', group: 'wan' },
      { ts: 3000, type: 'outage', group: 'wan', value: 100, cause: 'upstream', ongoing: false },
      { ts: 990, type: 'outage', group: 'wan', value: 40, cause: 'redial', ongoing: false },
    ]);
  });

  it('folds the WAN events of an outage that began before the range (outage itself not shown)', () => {
    const folded = [outage(900, 1030, 'redial')];
    expect(toItems([ev(1025, 'wan_up')], [], folded)).toEqual([]);
    // Without the fold list the event stays as its own row.
    expect(toItems([ev(1025, 'wan_up')])).toHaveLength(1);
  });

  it('ignores a plugin event that happens to be called outage', () => {
    expect(toItems([ev(5, 'outage')])).toEqual([]);
  });
});

describe('filterItems', () => {
  it('filters by group and by device', () => {
    const items = toItems([
      ev(3, 'device_online', A),
      ev(2, 'wifi_connect', A, { value: 5180 }),
      ev(1, 'device_online', B),
      ev(0, 'daemon_start'),
    ]);
    expect(filterItems(items, { group: 'presence' }).map((i) => i.ts)).toEqual([3, 1]);
    expect(filterItems(items, { mac: A }).map((i) => i.ts)).toEqual([3, 2]);
    expect(filterItems(items, {})).toHaveLength(4);
  });
});

describe('buildRows', () => {
  const rows = (events: AgentEvent[], outages: Outage[] = []) => buildRows(toItems(events, outages));

  it("merges one device's flapping within a group while each gap stays within 10 minutes", () => {
    const r = rows([
      ev(10_000 + 2 * MERGE_GAP, 'device_online', A),
      ev(10_000 + MERGE_GAP, 'device_offline', A),
      ev(10_000, 'device_online', A),
      // 601 s before the previous one: a row of its own.
      ev(10_000 - MERGE_GAP - 1, 'device_offline', A),
    ]);
    expect(r.map((x) => [x.ts, x.first, x.items.length, x.types])).toEqual([
      [10_000 + 2 * MERGE_GAP, 10_000, 3, ['device_online', 'device_offline']],
      [10_000 - MERGE_GAP - 1, 10_000 - MERGE_GAP - 1, 1, ['device_offline']],
    ]);
  });

  it('keeps devices and groups apart, even when their events interleave', () => {
    const r = rows([
      ev(500, 'device_offline', A),
      ev(450, 'device_offline', B),
      ev(400, 'wifi_disconnect', A, { value: 2412 }),
      ev(300, 'device_online', A),
      ev(200, 'device_online', B),
    ]);
    expect(r.map((x) => [x.mac, x.group, x.items.map((i) => i.ts)])).toEqual([
      [A, 'presence', [500, 300]],
      [B, 'presence', [450, 200]],
      [A, 'wifi', [400]],
    ]);
  });

  it('never merges outages, and an outage ends the WAN run around it', () => {
    const r = rows([ev(2000, 'wan_up'), ev(1900, 'wan_down'), ev(1500, 'wan_up')], [outage(1700, 1750, 'upstream')]);
    expect(r.map((x) => [x.types, x.items.length])).toEqual([
      [['wan_down', 'wan_up'], 2],
      [['outage'], 1],
      [['wan_up'], 1],
    ]);
  });

  it('marks a row severe when any of its events is', () => {
    const r = rows([
      ev(200, 'traffic_spike', A, { value: 1, severe: false }),
      ev(100, 'upload_high', A, { value: 2, severe: true }),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severe: true, types: ['traffic_spike', 'upload_high'] });
  });

  it('gives every row a distinct key', () => {
    const r = rows(
      [ev(900, 'device_online', A), ev(900, 'device_online', B), ev(100, 'device_online', A)],
      [outage(900, 950, 'upstream')],
    );
    expect(r).toHaveLength(4);
    expect(new Set(r.map((x) => x.key)).size).toBe(4);
  });
});

describe('dayRange (calendar days in the phone time zone; jest runs in Asia/Shanghai)', () => {
  const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min);
  const sec = (d: Date) => d.getTime() / 1000;

  it('gives today from midnight to the next midnight', () => {
    expect(dayRange(0, at(2026, 11, 30, 15, 42))).toEqual({ start: sec(at(2026, 11, 30)), end: sec(at(2026, 11, 31)) });
  });

  it('counts back over month and year ends by the calendar', () => {
    expect(dayRange(1, at(2027, 0, 1, 0, 5))).toEqual({ start: sec(at(2026, 11, 31)), end: sec(at(2027, 0, 1)) });
    expect(dayRange(31, at(2027, 2, 1, 12))).toEqual({ start: sec(at(2027, 0, 29)), end: sec(at(2027, 0, 30)) });
    expect(dayRange(1, at(2026, 11, 30)).start).toBe(Date.UTC(2026, 11, 28, 16) / 1000);
  });
});

describe('recentRange', () => {
  it('ends at the next full minute and reaches 7 days back', () => {
    expect(recentRange(1_800_000_030_000)).toEqual({ start: 1_800_000_060 - 7 * 86_400, end: 1_800_000_060 });
  });
});
