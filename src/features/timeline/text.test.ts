import { i18n, initI18n, type AppT } from '@/i18n';

import { buildRows, toItems, type TimelineItem } from './model';
import { dayLabel, describeItem, describeRow, rowLook, rowTime } from './text';

const t = () => i18n.t as unknown as AppT;
const sec = (d: Date) => d.getTime() / 1000;
const A = 'AA:BB:CC:00:00:01';
const item = (type: TimelineItem['type'], extra: Partial<TimelineItem> = {}): TimelineItem => ({
  ts: 1000,
  type,
  group: 'presence',
  ...extra,
});

beforeAll(() => initI18n('en'));
afterEach(() => i18n.changeLanguage('en'));

describe('describeItem', () => {
  it('names the event and its value', () => {
    expect(describeItem(t(), item('device_online'), 'en')).toBe('Online');
    expect(describeItem(t(), item('wifi_connect', { value: 5180 }), 'en')).toBe('Joined Wi-Fi · 5 GHz');
    expect(describeItem(t(), item('wifi_disconnect', { value: 2412 }), 'en')).toBe('Left Wi-Fi · 2.4 GHz');
    expect(describeItem(t(), item('quota_exceeded', { value: 1024 ** 3 }), 'en')).toBe('Quota used up · 1.0 GB');
    expect(describeItem(t(), item('traffic_spike', { value: 1_288_490_189 }), 'en')).toBe(
      'Traffic spike: 1.2 GB in 15 minutes',
    );
    expect(describeItem(t(), item('upload_high', { value: 50 * 1024 ** 2 }), 'en')).toBe(
      'Heavy upload: 50.0 MB in an hour',
    );
    expect(describeItem(t(), item('conns_high', { value: 180 }), 'en')).toBe('180 connections at once');
  });

  it('describes outages with cause and length', () => {
    expect(describeItem(t(), item('outage', { value: 125, cause: 'redial' }), 'en')).toBe('Reconnect · 2m 5s');
    expect(describeItem(t(), item('outage', { value: 30, cause: 'upstream', ongoing: true }), 'en')).toBe(
      'Upstream unreachable · ongoing',
    );
  });

  it('tells the two kinds of WAN address change apart', () => {
    expect(describeItem(t(), item('wan_address', { value: 1 }), 'en')).toBe('New address after reconnecting');
    expect(describeItem(t(), item('wan_address', { value: 2 }), 'en')).toBe('Address changed while connected');
    expect(describeItem(t(), item('wan_address'), 'en')).toBe('WAN address changed');
  });

  it('shows the new WAN address when the history has the record (plan F)', () => {
    const wan = [{ ts: 900, reason: 'redial' as const, ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' }];
    expect(describeItem(t(), item('wan_address', { value: 1, group: 'wan' }), 'en', wan)).toBe(
      'New address after reconnecting: 203.0.113.45 · 2001:db8:45::/56',
    );
    // no record (history not loaded, or older than ten minutes before the event): E's own text
    expect(describeItem(t(), item('wan_address', { value: 1, group: 'wan' }), 'en', [])).toBe(
      'New address after reconnecting',
    );
  });

  it('leaves out values that cannot be right (a clock set back prints as a huge unsigned number)', () => {
    expect(describeItem(t(), item('time_jump', { value: 3600 }), 'en')).toBe('Clock adjusted by 1h');
    // -2048 s printed as u64 (2^64 - 2048 is exactly representable as a double).
    expect(describeItem(t(), item('time_jump', { value: 2 ** 64 - 2048 }), 'en')).toBe('Clock adjusted');
    expect(describeItem(t(), item('wifi_connect'), 'en')).toBe('Joined Wi-Fi');
  });
});

describe('rows', () => {
  const at = (h: number, m: number, s = 0) => sec(new Date(2027, 0, 14, h, m, s));
  const merged = buildRows(
    toItems([
      { ts: at(19, 21), type: 'device_online', mac: A },
      { ts: at(19, 15), type: 'device_offline', mac: A },
      { ts: at(19, 10), type: 'device_offline', mac: A },
    ]),
  )[0];
  const single = buildRows(toItems([{ ts: at(19, 10), type: 'device_offline', mac: A }]))[0];

  it('names the merged types and how many', () => {
    expect(describeRow(t(), merged, 'en')).toBe('Online / Offline ×3');
    expect(describeRow(t(), single, 'en')).toBe('Offline');
  });

  it('says it in Chinese too', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(describeRow(t(), merged, 'zh-CN')).toBe('上线 / 下线 ×3');
  });

  it('gives the time, or the span of a merged row', () => {
    expect(rowTime(single, 'en')).toBe('19:10');
    expect(rowTime(merged, 'en')).toBe('19:10–19:21');
    expect(rowTime(single, 'en', true)).toBe('Jan 14, 19:10');
    expect(rowTime(merged, 'en', true)).toBe('Jan 14, 19:10–19:21');
  });

  it('picks icon and tone from the group and the newest event', () => {
    expect(rowLook(single)).toEqual({ icon: 'devices', tone: 'muted' });
    expect(rowLook(merged)).toEqual({ icon: 'devices', tone: 'accent' });
    const [spike] = buildRows(toItems([{ ts: 1, type: 'traffic_spike', mac: A, value: 1, severe: true }]));
    expect(rowLook(spike)).toEqual({ icon: 'warning', tone: 'danger' });
    const [drop] = buildRows(toItems([], [{ start: 1, end: 9, duration: 8, cause: 'redial', ongoing: false }]));
    expect(rowLook(drop)).toEqual({ icon: 'globe', tone: 'warning' });
  });
});

describe('dayLabel', () => {
  it('says today and yesterday, then the date with its weekday', () => {
    const day = sec(new Date(2027, 0, 12));
    expect(dayLabel(t(), day, 0, 'en')).toBe('Today');
    expect(dayLabel(t(), day, 1, 'en')).toBe('Yesterday');
    expect(dayLabel(t(), day, 3, 'en')).toBe('Tue, Jan 12');
  });
});
