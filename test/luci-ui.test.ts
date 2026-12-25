/**
 * The LuCI app's shared chart frame (routelink/chart.js), tables (routelink/table.js) and the charts and
 * tables of routelink/common.js and the access log, run with the stubs of test/luci.ts.
 * Times are in Asia/Shanghai (jest.config.js).
 */
import { E, findAll, loadLuci, textOf, type LuciNode } from './luci';

const charts = loadLuci('routelink/chart.js');
const tbl = loadLuci('routelink/table.js');
const rpc = { declare: () => () => Promise.resolve() };
const rl = loadLuci('routelink/common.js', { rpc, ui: {}, charts, tbl });

const at = (h: number, m: number, s = 0) => Date.UTC(2026, 11, 25, h - 8, m, s) / 1000; // local time on 2026-12-25

const svgText = (n: LuciNode) => findAll(n, (c) => c.tag === 'text');
const spansOf = (n: LuciNode, cls: string) => findAll(n, (c) => String(c.attrs.class ?? '') === cls);

describe('chart frame', () => {
  it('picks round scales', () => {
    expect(charts.niceScale(5_300_000, 4)).toEqual({ top: 6_000_000, step: 2_000_000, ticks: [0, 2e6, 4e6, 6e6] });
    expect(charts.niceScale(0).ticks).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(charts.niceScale(9, 4).ticks).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(charts.niceScale(130, 4).ticks).toEqual([0, 50, 100, 150]);
  });

  it('ticks a two-minute window every 30 s with seconds, so no two labels are the same', () => {
    const ticks = charts.timeTicks(at(11, 57, 58), at(11, 59, 58), 6);
    expect(ticks.map((k: { label: string }) => k.label)).toEqual(['11:58:00', '11:58:30', '11:59:00', '11:59:30']);
  });

  it('ticks a day in hours and marks midnight with the date', () => {
    const labels = charts.timeTicks(at(0, 0), at(24, 0), 8).map((k: { label: string }) => k.label);
    expect(labels).toEqual(['12/25', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00', '12/26']);
    expect(charts.timeTicks(at(0, 0) - 6 * 86400, at(0, 0), 7).map((k: { label: string }) => k.label)[0]).toBe('12/19');
  });

  it('lays labels out in HTML around a plot of shapes only', () => {
    const plot = charts.plot(100);
    charts.gridLines(plot, 100, [0, 0.5, 1]);
    const node = charts.frame({
      panes: [{ height: 100, plot, y: [{ f: 0, label: '0' }, { f: 1, label: '6 Mbit/s' }] }],
      x: [{ f: 0, label: 'a' }, { f: 0.5, label: 'b' }, { f: 1, label: 'c' }],
      legend: [{ color: '#123456', label: 'Download', value: '1 Mbit/s' }],
    });
    expect(plot.attrs.preserveAspectRatio).toBe('none');
    expect(svgText(node)).toHaveLength(0);
    // Gridlines keep one pixel however far the plot is stretched.
    for (const line of findAll(plot, (c) => c.tag === 'line')) expect(line.attrs['vector-effect']).toBe('non-scaling-stroke');
    const x = spansOf(node, 'rl-chart-x')[0];
    expect(x.children.map((c) => c.attrs.style.match(/translateX\(([^)]+)\)/)[1])).toEqual(['0', '-50%', '-100%']);
    expect(textOf(node)).toContain('6 Mbit/s');
    expect(textOf(spansOf(node, 'rl-chart-legend')[0])).toBe('Download1 Mbit/s');
  });
});

describe('WAN chart', () => {
  // The user's screenshot: up to 5.3 Mbit/s upload over a live window of 2 s points.
  const points = Array.from({ length: 30 }, (_, i) => [at(11, 58) + i * 2, 225_000 * 2, 662_500 * 2 * (i % 2 ? 1 : 0.8)]);

  it('labels a round y scale in a margin and spreads time ticks across the window', () => {
    const node = rl.chart(points, 2, 140, { domain: [at(11, 58, 58) - 120, at(11, 58, 58)], values: ['1.8 Mbit/s', '5.3 Mbit/s'] });
    expect(svgText(node)).toHaveLength(0);
    const text = textOf(node);
    for (const label of ['0', '2 Mbit/s', '4 Mbit/s', '6 Mbit/s', '11:57:00', '11:57:30', '11:58:00', '11:58:30'])
      expect(text).toContain(label);
    expect(textOf(spansOf(node, 'rl-chart-legend')[0])).toBe('↓ Download1.8 Mbit/s↑ Upload5.3 Mbit/s');
    // Areas first, then both lines on top, drawn at a fixed width.
    const paths = findAll(node, (c) => c.tag === 'path');
    expect(paths.map((p) => (p.attrs.fill === 'none' ? 'line' : 'area'))).toEqual(['area', 'area', 'line', 'line']);
    expect(paths[2].attrs['vector-effect']).toBe('non-scaling-stroke');
  });

  it('draws an empty chart and gaps', () => {
    expect(() => rl.chart([], 2, 140, { domain: [0, 120] })).not.toThrow();
    const gap = rl.chart([[at(10, 0), 1, 1], [at(10, 5), null, null], [at(10, 10), 1, 1]], 300);
    expect(findAll(gap, (c) => c.tag === 'rect' && c.attrs['fill-opacity'] === '0.06')).toHaveLength(1);
  });

  it('formats axis rates without a needless decimal', () => {
    expect(rl.formatRateTick(0)).toBe('0');
    expect(rl.formatRateTick(250_000)).toBe('2 Mbit/s');
    expect(rl.formatRateTick(31_250)).toBe('250 kbit/s');
    expect(rl.formatRateTick(312_500)).toBe('2.5 Mbit/s');
  });

  it('keeps the signal chart free of stretched text too', () => {
    const node = rl.signalChart([[at(9, 0), -55, -60], [at(9, 5), null, null], [at(9, 10), -72, -80]], 160);
    expect(svgText(node)).toHaveLength(0);
    expect(textOf(node)).toContain('-70 dBm');
  });
});

describe('tables', () => {
  it('compares raw values: numbers numerically, text naturally, blanks last', () => {
    const rows = [5, null, 1_288_490_188, 9_216, undefined, 700].map((v) => ({ v }));
    const asc = tbl.sortRows(rows, (r: { v: number }) => r.v, false).map((r: { v: number }) => r.v);
    expect(asc).toEqual([700, 5, 9_216, 1_288_490_188, null, undefined].sort((a, b) =>
      a == null ? 1 : b == null ? -1 : a - b));
    expect(tbl.sortRows(rows, (r: { v: number }) => r.v, true).map((r: { v: number }) => r.v).slice(0, 2)).toEqual([
      1_288_490_188, 9_216,
    ]);
    const names = ['device 10', 'Device 2', 'apple'].map((n) => ({ n }));
    expect(tbl.sortRows(names, (r: { n: string }) => r.n, false).map((r: { n: string }) => r.n)).toEqual([
      'apple',
      'Device 2',
      'device 10',
    ]);
  });

  it('orders addresses by number', () => {
    const ips = ['2001:db8::1', '192.168.1.10', '10.0.0.10', '192.168.1.9', '10.0.0.2', 'fe80::1', '::1'];
    const sorted = [...ips].sort((a, b) => (tbl.ipKey(a) < tbl.ipKey(b) ? -1 : 1));
    expect(sorted).toEqual(['10.0.0.2', '10.0.0.10', '192.168.1.9', '192.168.1.10', '::1', '2001:db8::1', 'fe80::1']);
    expect(tbl.ipKey(null)).toBeNull();
    const macs = ['9e:bb:92:60:0c:c9', '12:41:a2:88:f0:6d', '0E:C7:0C:7B:31:CC', '\uffff3a:f4:26:99:e0:f3'];
    expect(tbl.sortRows(macs, (m: string) => m, false)).toEqual([macs[2], macs[1], macs[0], macs[3]]);
  });

  it('numbers the pages with gaps', () => {
    expect(tbl.pageList(0, 5)).toEqual([0, 1, 2, 3, 4]);
    expect(tbl.pageList(0, 20)).toEqual([0, 1, 2, 3, 4, null, 19]);
    expect(tbl.pageList(9, 20)).toEqual([0, null, 8, 9, 10, null, 19]);
    expect(tbl.pageList(18, 20)).toEqual([0, null, 15, 16, 17, 18, 19]);
  });

  const rows = Array.from({ length: 60 }, (_, i) => ({ name: `dev ${i + 1}`, bytes: ((i * 37) % 60) * 1024 }));
  const make = (extra = {}) =>
    tbl.create({
      columns: [
        { title: 'Name', value: (r: { name: string }) => r.name, render: (r: { name: string }) => r.name },
        { title: 'Bytes', desc: true, value: (r: { bytes: number }) => r.bytes, render: (r: { bytes: number }) => rl.formatBytes(r.bytes) },
        { title: 'Note', render: () => '' },
      ],
      rows,
      ...extra,
    });
  const header = (t: { node: LuciNode }) => findAll(t.node, (c) => c.tag === 'th');
  const cells = (t: { node: LuciNode }, col: number) =>
    findAll(t.node, (c) => c.tag === 'tr' && c.attrs.class === 'tr').map((tr) => textOf(tr.children[col]));
  const buttons = (t: { node: LuciNode }) => findAll(t.node, (c) => c.tag === 'button');
  const button = (t: { node: LuciNode }, label: string) => buttons(t).find((b) => textOf(b) === label || b.attrs.title === label)!;

  it('sorts on a click, numbers by their raw value, and marks the direction', () => {
    const t = make();
    expect(header(t)[2].attrs.click).toBeUndefined(); // no value: not sortable
    header(t)[1].attrs.click();
    expect(header(t)[1].attrs['aria-sort']).toBe('descending');
    expect(textOf(header(t)[1])).toBe('Bytes▼');
    expect(cells(t, 1).slice(0, 2)).toEqual(['59.0 KB', '58.0 KB']);
    header(t)[1].attrs.click();
    expect(textOf(header(t)[1])).toBe('Bytes▲');
    expect(cells(t, 1).slice(0, 2)).toEqual(['0 B', '1.00 KB']);
    header(t)[0].attrs.keydown({ key: 'Enter', preventDefault: () => {} });
    expect(cells(t, 0).slice(0, 3)).toEqual(['dev 1', 'dev 2', 'dev 3']);
    expect(textOf(header(t)[1])).toBe('Bytes↕');
  });

  it('pages: range text, numbered pages, first/previous/next/last, page size and jump', () => {
    const t = make({ sort: [0, false] });
    expect(textOf(t.node)).toContain('Showing 1–25 of 60');
    expect(buttons(t).map((b) => textOf(b))).toEqual(['«', '‹', '1', '2', '3', '›', '»', 'Go']);
    expect(button(t, 'First page').attrs.disabled).toBe('');
    button(t, 'Next page').attrs.click();
    expect(cells(t, 0)[0]).toBe('dev 26');
    expect(textOf(t.node)).toContain('Showing 26–50 of 60');
    button(t, 'Last page').attrs.click();
    expect(cells(t, 0)).toHaveLength(10);
    expect(button(t, 'Next page').attrs.disabled).toBe('');

    const select = findAll(t.node, (c) => c.tag === 'select')[0];
    expect(select.children.map((o) => textOf(o))).toEqual(['10', '25', '50', '100']);
    select.attrs.change({ target: { value: '10' } });
    expect(textOf(t.node)).toContain('Showing 51–60 of 60'); // stays on the rows it showed
    expect(textOf(findAll(t.node, (c) => String(c.attrs.class) === 'rl-pager-pages')[0])).toBe('«‹123456›»');

    const jump = findAll(t.node, (c) => c.tag === 'input')[0];
    jump.value = '2';
    jump.attrs.keydown({ key: 'Enter' });
    expect(textOf(t.node)).toContain('Showing 11–20 of 60');
    jump.value = '99';
    button(t, 'Go').attrs.click();
    expect(textOf(t.node)).toContain('Showing 11–20 of 60');
  });

  it('keeps sort and page across refreshes, starts over on new data, and hides the pager for short lists', () => {
    const t = make({ sort: [0, false] });
    button(t, 'Next page').attrs.click();
    t.setRows(rows.slice());
    expect(cells(t, 0)[0]).toBe('dev 26');
    t.setRows(rows.slice(0, 40), true);
    expect(cells(t, 0)[0]).toBe('dev 1');
    t.setRows(rows.slice(0, 8));
    expect(findAll(t.node, (c) => String(c.attrs.class) === 'rl-pager')).toHaveLength(0);
    t.setRows([]);
    expect(textOf(t.node)).toContain('No data.');
  });

  it('asks the router for a page when the rows come from it', async () => {
    const calls: unknown[] = [];
    const t = tbl.create({
      columns: [{ title: 'Time', desc: true, value: (r: number) => r, render: (r: number) => String(r) }],
      sort: [0, true],
      fetch: async (q: object) => {
        calls.push(q);
        return { total: 230, rows: [1, 2, 3] };
      },
    });
    expect(calls).toHaveLength(0); // waits for the caller's first reload
    await t.reload(true);
    expect(calls).toEqual([{ page: 0, size: 25, column: 0, desc: true }]);
    expect(textOf(t.node)).toContain('Showing 1–25 of 230');
    button(t, 'Last page').attrs.click();
    await Promise.resolve();
    expect(calls[1]).toEqual({ page: 9, size: 25, column: 0, desc: true });
  });
});

describe('access log pages', () => {
  it('fetches oldest-first pages from the end of the newest-first log', async () => {
    const calls: number[][] = [];
    const rlStub = { dns: async (_m: unknown, _s: number, _e: number, _q: unknown, limit: number, offset: number) => {
      calls.push([offset, limit]);
      return { count: 230, records: Array.from({ length: limit }, (_, i) => ({ ts: 1000 - offset - i })) };
    } };
    const view = loadLuci('view/routelink/dns.js', { form: {}, uci: {}, ui: {}, rl: rlStub, ins: {}, tbl });
    const ctx = { dnsQuery: { count: 230 } };
    const newest = await view.fetchDnsPage.call(ctx, { page: 0, size: 100, desc: true });
    expect(newest.rows[0].ts).toBe(1000);
    const oldest = await view.fetchDnsPage.call(ctx, { page: 0, size: 100, desc: false });
    const last = await view.fetchDnsPage.call(ctx, { page: 2, size: 100, desc: false });
    expect(calls).toEqual([
      [0, 100],
      [130, 100],
      [0, 30],
    ]);
    // Oldest first: the 230th newest (ts 771) leads, the newest ends the last page.
    expect(oldest.rows[0].ts).toBe(771);
    expect(last.rows[last.rows.length - 1].ts).toBe(1000);
  });
});

it('draws destination tables with sortable bytes and a share bar', () => {
  const t = rl.destinationTable(
    [
      { host: 'a.example', ip: '203.0.113.1', rx: 10, tx: 0, conns: 1 },
      { host: '', ip: '203.0.113.2', rx: 5_000_000, tx: 1, conns: 9 },
    ],
    { badgeOf: () => E('span', { class: 'rl-badge' }, ['A']) },
  );
  const firstCells = findAll(t.node, (c) => c.tag === 'tr' && c.attrs.class === 'tr').map((tr) => textOf(tr.children[0]));
  expect(firstCells).toEqual(['A203.0.113.2', 'Aa.example203.0.113.1']);
  expect(findAll(t.node, (c) => c.attrs['data-title'] === 'Total').length).toBe(2);
});
