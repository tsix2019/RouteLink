import type { DnsRecord } from '@/api/services/agent-control';

import {
  activity,
  bucketStep,
  colorSlots,
  columns,
  dnsKey,
  OTHER,
  rank,
  rankDestinationsByApp,
  timeline,
  topWithOther,
  UNKNOWN,
} from './insights';

// Tests run in Asia/Shanghai (UTC+8): 2026-12-24 00:00 local.
const MIDNIGHT = Date.UTC(2026, 11, 23, 16) / 1000;
const HOUR = 3600;

const rec = (ts: number, name: string, mac = 'AA:BB:CC:00:00:01'): DnsRecord => ({
  ts,
  mac,
  name,
  type: 'A',
  rcode: 'NOERROR',
  answers: [],
});

describe('rankDestinationsByApp', () => {
  it('adds up the hosts of a service and keeps unknown names apart', () => {
    const list = rankDestinationsByApp(
      [
        { host: 'upos-sz.bilivideo.com', ip: '1', rx: 600, tx: 0, conns: 3 },
        { host: 'www.bilibili.com', ip: '2', rx: 100, tx: 100, conns: 2 },
        { host: 'wx.qq.com', ip: '3', rx: 50, tx: 50, conns: 1 },
        { ip: '4', rx: 100, tx: 0, conns: 1 },
      ],
      'en',
      'Unknown',
    );
    expect(list.map((r) => [r.key, r.label, r.value, r.members])).toEqual([
      ['svc:bilibili', 'Bilibili', 800, 2],
      [UNKNOWN, 'Unknown', 100, 1],
      ['svc:wechat', 'WeChat', 100, 1],
    ]);
    expect(list[0].share).toBeCloseTo(0.8);
  });
});

describe('topWithOther', () => {
  const list = rank(
    ['a', 'a', 'a', 'b', 'b', 'c', 'd'],
    (x) => ({ key: x, label: x }),
    () => 1,
  );
  it('folds the rest into Other', () => {
    expect(topWithOther(list, 2, 'Other').map((r) => [r.key, r.value, r.members])).toEqual([
      ['a', 3, 3],
      ['b', 2, 2],
      [OTHER, 2, 2],
    ]);
  });
  it('shows a single remaining entry instead of an Other of one', () => {
    expect(topWithOther(list, 3, 'Other').map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('activity', () => {
  it('picks round steps for the span', () => {
    expect(bucketStep(HOUR)).toBe(300);
    expect(bucketStep(24 * HOUR)).toBe(1800);
    expect(bucketStep(16 * HOUR)).toBe(1800);
    expect(bucketStep(7 * 24 * HOUR)).toBe(21_600);
    expect(bucketStep(365 * 24 * HOUR)).toBe(86_400);
  });

  it('counts per local hour from the hour before the start', () => {
    const start = MIDNIGHT + 30 * 60; // 00:30
    const end = MIDNIGHT + 3 * HOUR;
    const times = [MIDNIGHT + 40 * 60, MIDNIGHT + HOUR + 1, MIDNIGHT + HOUR + 2, end, MIDNIGHT];
    const a = activity(times, start, end, start, HOUR);
    expect(a.buckets).toEqual([
      { t: MIDNIGHT, count: 1 },
      { t: MIDNIGHT + HOUR, count: 2 },
      { t: MIDNIGHT + 2 * HOUR, count: 0 },
    ]);
  });

  it('marks buckets before the loaded records as missing', () => {
    const a = activity([MIDNIGHT + 2 * HOUR + 5], MIDNIGHT, MIDNIGHT + 3 * HOUR, MIDNIGHT + HOUR + 1800, HOUR);
    expect(a.buckets.map((b) => b.count)).toEqual([null, 0, 1]);
  });

  it('is empty for an empty range', () => {
    expect(activity([], MIDNIGHT, MIDNIGHT).buckets).toEqual([]);
  });
});

describe('timeline', () => {
  const records = [
    rec(MIDNIGHT + 30, 'wx.qq.com'),
    rec(MIDNIGHT + 10, 'weixin.qq.com'),
    rec(MIDNIGHT + 20, 'www.bilibili.com', 'AA:BB:CC:00:00:02'),
    rec(MIDNIGHT + 5, 'example.org'),
    rec(MIDNIGHT + 40, 'example.org'),
    rec(MIDNIGHT + 50, 'wx.qq.com'),
  ];

  it('keeps the busiest apps with their lookup times in order', () => {
    const rows = timeline(records, (r) => dnsKey(r, 'app', 'zh-CN', (m) => m), 2);
    expect(rows.map((r) => [r.key, r.label, r.times])).toEqual([
      ['svc:wechat', '微信', [MIDNIGHT + 10, MIDNIGHT + 30, MIDNIGHT + 50]],
      ['site:example.org', 'example.org', [MIDNIGHT + 5, MIDNIGHT + 40]],
    ]);
    expect(rows[0].service?.id).toBe('wechat');
  });

  it('groups by device on request', () => {
    const rows = timeline(records, (r) => dnsKey(r, 'device', 'en', (m) => `dev ${m.slice(-2)}`), 5);
    expect(rows.map((r) => [r.key, r.label, r.times.length])).toEqual([
      ['mac:AA:BB:CC:00:00:01', 'dev 01', 5],
      ['mac:AA:BB:CC:00:00:02', 'dev 02', 1],
    ]);
  });
});

describe('columns', () => {
  it('merges times into pixel columns', () => {
    expect(columns([0, 1, 50, 99, 100, -1], 0, 100, 10, 2)).toEqual([
      [0, 2],
      [4, 1],
      [8, 1],
    ]);
    expect(columns([1], 0, 100, 0)).toEqual([]);
  });
});

describe('colorSlots', () => {
  it('gives slots in ranking order, skipping Other, up to the palette size', () => {
    expect([...colorSlots(['a', OTHER, 'b', 'c'], 2)]).toEqual([
      ['a', 0],
      ['b', 1],
    ]);
  });
});
