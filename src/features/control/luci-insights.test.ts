/**
 * The LuCI app's copy of the rankings (openwrt/luci-app-routelink/.../routelink/insights.js) must match the
 * app: the same service table (scripts/sync-luci-services.js) and the same answers for the same records.
 * The module runs here with stubs for LuCI's baseclass, E() and the few DOM calls its charts make.
 */
import fs from 'fs';
import path from 'path';

import type { DnsRecord } from '@/api/services/agent-control';

import * as app from './insights';
import { appOf, SERVICES, serviceOf, siteOf } from './services';

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, 'openwrt/luci-app-routelink/htdocs/luci-static/resources/routelink/insights.js');

interface Node {
  tag: string;
  attrs: Record<string, unknown>;
  children: Node[];
  textContent?: string;
  setAttribute(k: string, v: unknown): void;
  appendChild(c: Node): void;
  addEventListener(): void;
}

function node(tag: string, attrs: Record<string, unknown> = {}, children: unknown = []): Node {
  const n: Node = {
    tag,
    attrs: { ...attrs },
    children: [],
    setAttribute: (k, v) => {
      n.attrs[k] = v;
    },
    appendChild: (c) => {
      n.children.push(c);
    },
    addEventListener: () => {},
  };
  const list = Array.isArray(children) ? children : [children];
  for (const c of list)
    n.children.push(typeof c === 'string' ? ({ tag: '#text', textContent: c } as Node) : (c as Node));
  return n;
}

function loadLuci(): any {
  const source = fs.readFileSync(FILE, 'utf8');
  const E = (tag: unknown, attrs?: Record<string, unknown>, children?: unknown) =>
    Array.isArray(tag) ? node('#fragment', {}, tag) : node(String(tag), attrs, children);
  const document = {
    createElementNS: (_ns: string, tag: string) => node(tag),
    documentElement: { getAttribute: () => 'en' },
  };
  return new Function('baseclass', 'E', 'document', source)({ extend: (o: object) => o }, E, document);
}

const luci = loadLuci();

const HOSTS = [
  'wx.qq.com',
  'v.qq.com',
  'qq.com',
  'notqq.com',
  'p3-pc.douyinpic.com',
  'upos-sz-mirrorcos.bilivideo.com',
  'yt3.ggpht.com',
  'lh3.ggpht.com',
  'WWW.NETFLIX.COM.',
  'cdn.example.co.uk',
  'iot-api.example-camera.com',
  '203.0.113.9',
  '2001:db8::1',
  'localhost',
];

describe('LuCI insights', () => {
  it('carries the app’s service table (run node scripts/sync-luci-services.js)', () => {
    expect(luci.SERVICES).toEqual(SERVICES);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { render } = require('../../../scripts/sync-luci-services.js');
    const source = fs.readFileSync(FILE, 'utf8');
    expect(render(source, SERVICES)).toBe(source);
  });

  it.each(HOSTS)('matches %s like the app', (host) => {
    expect(luci.serviceOf(host)?.id).toBe(serviceOf(host)?.id);
    expect(luci.siteOf(host)).toBe(siteOf(host));
    const a = appOf(host, 'zh-CN');
    expect(luci.appOf(host, true)).toMatchObject({ key: a.key, label: a.label });
  });

  const MIDNIGHT = Date.UTC(2026, 11, 23, 16) / 1000; // 2026-12-24 00:00 in Asia/Shanghai
  const records: DnsRecord[] = HOSTS.flatMap((name, i) =>
    Array.from({ length: (i % 4) + 1 }, (_, k) => ({
      ts: MIDNIGHT + i * 3_000 + k * 700,
      mac: `AA:BB:CC:00:00:0${i % 3}`,
      name,
      type: 'A',
      rcode: 'NOERROR',
      answers: [],
    })),
  );

  it('ranks, folds and buckets like the app', () => {
    const keyOf = (r: DnsRecord) => appOf(r.name, 'en');
    const ours = app.rank(records, keyOf, () => 1);
    const theirs = luci.rank(
      records,
      (r: DnsRecord) => luci.appOf(r.name, false),
      () => 1,
    );
    const strip = (l: app.Ranked[]) => l.map((r) => [r.key, r.label, r.value, r.share, r.members]);
    expect(strip(theirs)).toEqual(strip(ours));
    expect(strip(luci.topWithOther(theirs, 3, 'Other'))).toEqual(strip(app.topWithOther(ours, 3, 'Other')));

    const times = records.map((r) => r.ts);
    for (const [start, end, from] of [
      [MIDNIGHT, MIDNIGHT + 86_400, MIDNIGHT],
      [MIDNIGHT + 1_000, MIDNIGHT + 20_000, MIDNIGHT + 9_000],
      [MIDNIGHT - 7 * 86_400, MIDNIGHT + 3_600, MIDNIGHT - 86_400],
    ])
      expect(luci.activity(times, start, end, from)).toEqual(app.activity(times, start, end, from));

    const rowsOf = (rows: app.TimelineRow[]) => rows.map((r) => [r.key, r.times]);
    expect(rowsOf(luci.timeline(records, (r: DnsRecord) => luci.appOf(r.name, false), 4))).toEqual(
      rowsOf(app.timeline(records, keyOf, 4)),
    );
  });

  it('loads the newest records in pages', async () => {
    const calls: number[][] = [];
    const dns = async (_m: unknown, _s: number, end: number, _q: unknown, limit: number, offset: number) => {
      calls.push([offset, limit]);
      const n = Math.max(0, Math.min(limit, 2_300 - offset));
      return { count: 2_300, records: Array.from({ length: n }, (_, k) => ({ ts: end - offset - k })) };
    };
    const s = await luci.loadSample(dns, undefined, 0, 10_000, undefined, 2_100);
    expect(calls).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 100],
    ]);
    expect(s).toMatchObject({ count: 2_300, loadedFrom: 10_000 - 2_099 });
    expect(s.records).toHaveLength(2_100);
  });

  it('draws its charts', () => {
    const color = luci.colors(['a', 'other', 'b']);
    expect([color('a'), color('b'), color('other')]).toEqual([luci.SERIES[0], luci.SERIES[1], '#9a9aa0']);
    const donut = luci.donut(
      [
        { key: 'a', value: 3, color: '#111111', label: 'A' },
        { key: 'b', value: 1, color: '#222222', label: 'B' },
      ],
      '4 GB',
      'Total',
    );
    expect(donut.children.filter((c: Node) => c.tag === 'circle')).toHaveLength(3);
    const act = luci.activity(
      records.map((r) => r.ts),
      MIDNIGHT,
      MIDNIGHT + 86_400,
    );
    const bars = luci.activityChart(act, MIDNIGHT, MIDNIGHT + 86_400, '#123456', () => 'x');
    expect(bars.children.filter((c: Node) => c.tag === 'rect' && c.attrs.fill === '#123456').length).toBeGreaterThan(3);
    const strip = luci.stripTimeline(
      [{ key: 'a', label: 'A', color: '#111111', times: [MIDNIGHT + 10, MIDNIGHT + 20, MIDNIGHT + 50_000] }],
      MIDNIGHT,
      MIDNIGHT + 86_400,
      null,
      () => {},
    );
    expect(strip.tag).toBe('div');
    const badge = luci.badge(luci.serviceOf('wx.qq.com'));
    expect(badge.children[0].textContent).toBe('微');
    expect(luci.badge(null, 'example.com').children[0].textContent).toBe('E');
  });
});
