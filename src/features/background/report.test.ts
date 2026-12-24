import { DemoConnection } from '@/api/connection/demo/connection';
import { periodKey, periodOf } from '@/api/services/traffic-report';
import { initI18n, setLanguage } from '@/i18n';

import { dueReports, sendDueReports } from './report';

const DEC_1 = new Date(2026, 11, 1, 0, 20);

describe('report schedule', () => {
  it('only learns on the first round', () => {
    expect(dueReports(undefined, ['month', 'week'], DEC_1)).toEqual({
      due: [],
      learnt: { month: 'month:2026-11-01', week: 'week:2026-11-23' },
    });
  });

  it('reports a month once it is over, and only once', () => {
    const memory = { month: 'month:2026-10-01' };
    const first = dueReports(memory, ['month'], DEC_1);
    expect(first.due).toEqual([periodOf('month', new Date(2026, 10, 1))]);
    expect(first.learnt).toEqual(memory);
    expect(dueReports({ month: 'month:2026-11-01' }, ['month'], new Date(2026, 11, 20)).due).toEqual([]);
  });

  it('reports the week on Monday, and nothing for kinds turned off', () => {
    const memory = { month: 'month:2026-11-01', week: 'week:2026-12-14' };
    const monday = new Date(2026, 11, 28, 9);
    expect(dueReports(memory, ['month', 'week'], monday).due.map(periodKey)).toEqual(['week:2026-12-21']);
    expect(dueReports(memory, ['month'], monday).due).toEqual([]);
  });
});

describe('sendDueReports', () => {
  beforeAll(async () => {
    initI18n('en');
    await setLanguage('en');
  });

  it('sends last month’s summary that opens the report, then waits for the next month', async () => {
    const now = new Date(2026, 11, 1, 8).getTime();
    const conn = new DemoConnection(7, () => now, 0);
    const notify = jest.fn(async (_title: string, _body: string, _data?: Record<string, unknown>) => undefined);
    const router = { id: 'r1', name: 'Home' };

    // First round learns; pretend October was the last one reported.
    expect(await sendDueReports(conn, router, ['month'], notify, now)).toBe(0);
    const Storage = jest.requireMock<{ default: { setItem(k: string, v: string): Promise<void> } }>(
      'expo-sqlite/kv-store',
    ).default;
    await Storage.setItem('routelink.report', JSON.stringify({ r1: { month: 'month:2026-10-01' } }));

    expect(await sendDueReports(conn, router, ['month'], notify, now)).toBe(1);
    const [title, body, data] = notify.mock.calls[0];
    expect(title).toBe('Home: November 2026 report');
    expect(body).toMatch(/^↓ .+ · ↑ .+ \([+−±]\d+%\); Most: .+ \(.+\)/);
    expect(data).toEqual({ url: '/network/traffic/report?period=month%3A2026-11-01', routerId: 'r1' });

    expect(await sendDueReports(conn, router, ['month'], notify, now)).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  }, 60_000);
});
