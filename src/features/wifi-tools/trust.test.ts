import type { UciSection } from '@/api/uci';

import { markChanges, migrationUpdates, parseDeviceMarks } from './trust';

const section = (name: string, index: number, values: Record<string, string>): UciSection => ({
  '.name': name,
  '.type': 'device',
  '.anonymous': true,
  '.index': index,
  ...values,
});

describe('parseDeviceMarks', () => {
  it('reads device sections, normalises MACs, later sections win', () => {
    const marks = parseDeviceMarks({
      main: { '.name': 'main', '.type': 'routelink' },
      cfg01: section('cfg01', 1, { mac: 'aa-bb-cc-dd-ee-01', trusted: '1' }),
      cfg02: section('cfg02', 2, { mac: 'AA:BB:CC:DD:EE:02', watch: '1' }),
      cfg03: section('cfg03', 3, { mac: 'aa:bb:cc:dd:ee:01', trusted: '0', watch: '1', arrive: '0', leave_after: '1200' }),
      cfg04: section('cfg04', 5, { mac: 'AA:BB:CC:DD:EE:04', trusted: '1', arrive: '1', leave: '1' }),
      bad: section('bad', 4, { mac: 'nope', trusted: '1' }),
    });
    expect(marks).toEqual([
      {
        mac: 'AA:BB:CC:DD:EE:01',
        trusted: false,
        watch: true,
        // routelinkd's defaults: both reports on, ten minutes; arrive turned off here
        presence: { arrive: false, leave: true, leaveAfter: 20 },
        section: 'cfg03',
      },
      {
        mac: 'AA:BB:CC:DD:EE:02',
        trusted: false,
        watch: true,
        presence: { arrive: true, leave: true, leaveAfter: 10 },
        section: 'cfg02',
      },
      // arrive / leave mean nothing while not watched
      { mac: 'AA:BB:CC:DD:EE:04', trusted: true, watch: false, presence: { arrive: false, leave: false, leaveAfter: 10 }, section: 'cfg04' },
    ]);
  });
});

describe('markChanges', () => {
  const current = [
    { mac: 'AA:BB:CC:DD:EE:01', trusted: true, watch: false, presence: { arrive: false, leave: false, leaveAfter: 10 }, section: 'cfg01' },
    {
      mac: 'AA:BB:CC:DD:EE:02',
      trusted: true,
      watch: true,
      presence: { arrive: true, leave: true, leaveAfter: 10 },
      section: 'cfg02',
    },
  ];

  it('adds, updates and deletes sections', () => {
    expect(
      markChanges(current, [
        { mac: 'aa:bb:cc:dd:ee:03', trusted: true },
        { mac: 'AA:BB:CC:DD:EE:01', trusted: false },
        { mac: 'AA:BB:CC:DD:EE:02', trusted: false },
      ]),
    ).toEqual([
      {
        object: 'uci',
        method: 'add',
        params: { config: 'routelink', type: 'device', values: { mac: 'AA:BB:CC:DD:EE:03', trusted: '1', watch: '0' } },
      },
      { object: 'uci', method: 'delete', params: { config: 'routelink', section: 'cfg01' } },
      {
        object: 'uci',
        method: 'set',
        params: {
          config: 'routelink',
          section: 'cfg02',
          values: { trusted: '0', watch: '1', arrive: '1', leave: '1', leave_after: '600' },
        },
      },
    ]);
  });

  it('writes arrival / leave notices, and only a presence update turns watching on or off', () => {
    expect(
      markChanges(current, [
        { mac: 'AA:BB:CC:DD:EE:01', presence: { arrive: true, leave: false, leaveAfter: 20 } },
        { mac: 'AA:BB:CC:DD:EE:02', presence: { arrive: false, leave: false, leaveAfter: 20 } },
        { mac: 'AA:BB:CC:DD:EE:03', presence: { arrive: false, leave: true, leaveAfter: 5 } },
      ]),
    ).toEqual([
      {
        object: 'uci',
        method: 'set',
        params: {
          config: 'routelink',
          section: 'cfg01',
          values: { trusted: '1', watch: '1', arrive: '1', leave: '0', leave_after: '1200' },
        },
      },
      // still trusted: the section stays, not watched any more
      {
        object: 'uci',
        method: 'set',
        params: { config: 'routelink', section: 'cfg02', values: { trusted: '1', watch: '0' } },
      },
      {
        object: 'uci',
        method: 'add',
        params: {
          config: 'routelink',
          type: 'device',
          values: { mac: 'AA:BB:CC:DD:EE:03', trusted: '0', watch: '1', arrive: '0', leave: '1', leave_after: '300' },
        },
      },
    ]);
    // the delay of a device that is not reported changes nothing
    expect(
      markChanges(current, [{ mac: 'AA:BB:CC:DD:EE:01', presence: { arrive: false, leave: false, leaveAfter: 30 } }]),
    ).toEqual([]);
  });

  it('skips updates that change nothing', () => {
    expect(
      markChanges(current, [
        { mac: 'AA:BB:CC:DD:EE:01', trusted: true },
        { mac: 'x', trusted: true },
      ]),
    ).toEqual([]);
    expect(markChanges([], [{ mac: 'AA:BB:CC:DD:EE:09', trusted: false }])).toEqual([]);
  });
});

it('moves only devices the router does not trust yet', () => {
  expect(
    migrationUpdates(
      ['AA:BB:CC:DD:EE:01', 'AA:BB:CC:DD:EE:02'],
      [{ mac: 'AA:BB:CC:DD:EE:01', trusted: true, watch: false, presence: { arrive: false, leave: false, leaveAfter: 10 }, section: 'cfg01' }],
    ),
  ).toEqual([{ mac: 'AA:BB:CC:DD:EE:02', trusted: true }]);
});
