import { FixtureConnection } from '../../../test/fixture-connection';
import type { DnsRecord } from './agent-control';
import type { LimitRule } from './agent-rules';
import type { MacFilter } from './macfilter';
import type { ProxyGroup } from './proxy';
import {
  clockOf,
  collectReach,
  isFakeIp,
  leafNode,
  limitActive,
  macFilteredOf,
  matchesHost,
  normalizeReachHost,
  targetsOf,
  type ReachDnsFacts,
} from './reach';

describe('normalizeReachHost', () => {
  it('takes the host out of what people paste', () => {
    expect(normalizeReachHost('www.Example.com')).toBe('www.example.com');
    expect(normalizeReachHost(' https://user:pw@www.example.com:8443/watch?v=1#t ')).toBe('www.example.com');
    expect(normalizeReachHost('example.com.')).toBe('example.com');
    expect(normalizeReachHost('_dmarc.example.com')).toBe('_dmarc.example.com');
  });

  it('refuses what is not a domain name', () => {
    for (const bad of [
      '',
      'localhost',
      '192.0.2.1',
      'bad host.com',
      '-a.example.com',
      '例子.com',
      `${'a'.repeat(64)}.com`,
    ]) {
      expect([bad, normalizeReachHost(bad)]).toEqual([bad, null]);
    }
  });
});

describe('small helpers', () => {
  it('matches a name and its subdomains only', () => {
    expect(matchesHost('www.example.com', 'example.com')).toBe(true);
    expect(matchesHost('EXAMPLE.com', 'example.com')).toBe(true);
    expect(matchesHost('notexample.com', 'example.com')).toBe(false);
  });

  it('knows the FakeIP range', () => {
    expect(isFakeIp('198.18.0.7')).toBe(true);
    expect(isFakeIp('198.19.255.1')).toBe(true);
    expect(isFakeIp('198.20.0.1')).toBe(false);
    expect(isFakeIp('fd00::1')).toBe(false);
  });

  it('reads the router’s local clock with UTC getters', () => {
    // 1_800_000_000 = Friday 2027-01-15 08:00 when read as UTC.
    expect(clockOf(1_800_000_000)).toEqual({ weekday: 5, minute: 480 });
    expect(clockOf(undefined)).toBeNull();
    expect(clockOf(0)).toBeNull();
  });

  it('tells when a speed limit applies', () => {
    const rule: LimitRule = {
      mac: 'AA:BB:CC:00:00:01',
      enabled: true,
      download: 4000,
      upload: 1000,
      weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      start: '19:00',
      stop: '22:00',
    };
    expect(limitActive(rule, { weekday: 1, minute: 20 * 60 })).toBe(true);
    expect(limitActive(rule, { weekday: 6, minute: 20 * 60 })).toBe(false);
    expect(limitActive(rule, { weekday: 1, minute: 18 * 60 })).toBe(false);
    expect(limitActive(rule, null)).toBe(false);
    expect(limitActive({ ...rule, enabled: false }, { weekday: 1, minute: 20 * 60 })).toBe(false);
    const allDay = { ...rule, weekdays: [], start: undefined, stop: undefined };
    expect(limitActive(allDay, null)).toBe(true);
    expect(limitActive({ ...allDay, download: 0, upload: 0 }, null)).toBe(false);
  });

  it('follows group choices to the node that carries the traffic', () => {
    const groups: ProxyGroup[] = [
      { name: 'Proxy', type: 'Selector', selectable: true, now: 'Auto', nodes: [{ id: 'Auto', name: 'Auto' }] },
      {
        name: 'Auto',
        type: 'URLTest',
        selectable: false,
        now: 'HK',
        nodes: [
          { id: 'HK', name: 'HK', delayMs: 41 },
          { id: 'JP', name: 'JP', delayMs: null },
        ],
      },
    ];
    expect(leafNode(groups)).toEqual({ node: 'HK', delayMs: 41 });
    const main: ProxyGroup[] = [
      { name: 'main', type: 'main', selectable: true, now: 'cfg1', nodes: [{ id: 'cfg1', name: 'JP-Osaka' }] },
    ];
    expect(leafNode(main)).toEqual({ node: 'JP-Osaka', delayMs: undefined });
    expect(leafNode([])).toEqual({});
  });

  it('looks for the addresses this device got, else the router’s', () => {
    const rec = (answers: string[]): DnsRecord => ({
      ts: 1,
      mac: 'AA:BB:CC:00:00:01',
      name: 'www.example.com',
      type: 'A',
      rcode: 'NOERROR',
      answers,
    });
    const dns: ReachDnsFacts = {
      logged: true,
      device: [rec(['198.51.100.7', '0.0.0.0']), rec(['198.51.100.7', '2001:db8::7'])],
      others: [],
      router: { answers: [{ name: 'www.example.com', address: '198.51.100.9' }] },
    };
    expect(targetsOf(dns)).toEqual(['198.51.100.7']);
    expect(targetsOf({ ...dns, device: [rec(['0.0.0.0'])] })).toEqual([]);
    expect(targetsOf({ ...dns, device: [] })).toEqual(['198.51.100.9']);
    expect(targetsOf({ ...dns, device: [], router: null })).toEqual([]);
  });
});

describe('collectReach', () => {
  it('refuses a bad domain before asking the router anything', async () => {
    const conn = new FixtureConnection('none');
    await expect(
      collectReach(conn, { mac: 'AA:BB:CC:00:00:01', host: 'not a host', agent: null, proxies: [] }),
    ).rejects.toThrow('target-invalid');
    expect(conn.calls).toHaveLength(0);
  });
});

describe('macFilteredOf', () => {
  const MAC = '02:00:00:00:00:01';
  const OTHER = '02:00:00:00:00:02';
  const f = (ssid: string, mode: MacFilter['mode'], macs: string[]): MacFilter => ({
    section: ssid,
    ssid,
    radio: 'radio0',
    mode,
    macs,
  });

  it('ignores an allow list on another SSID than the device’s', () => {
    expect(macFilteredOf([f('main', 'disable', []), f('guest', 'allow', [OTHER])], MAC, 'main')).toEqual([]);
    expect(macFilteredOf([f('main', 'disable', []), f('guest', 'allow', [OTHER])], MAC, 'guest')).toEqual(['guest']);
  });

  it('with an unknown SSID lists the allow lists only when no SSID lets the device in', () => {
    const one = [f('main', 'disable', []), f('guest', 'allow', [OTHER])];
    expect(macFilteredOf(one, MAC, undefined)).toEqual([]);
    const both = [f('main', 'allow', [OTHER]), f('guest', 'allow', [OTHER])];
    expect(macFilteredOf(both, MAC, undefined)).toEqual(['main', 'guest']);
    expect(macFilteredOf([f('main', 'deny', [MAC]), f('guest', 'allow', [OTHER])], MAC, undefined)).toEqual([
      'main',
      'guest',
    ]);
  });

  it('always lists a deny entry, whichever SSID the device is on', () => {
    expect(macFilteredOf([f('main', 'disable', []), f('guest', 'deny', [MAC])], MAC, 'main')).toEqual(['guest']);
    expect(macFilteredOf([f('main', 'allow', [MAC]), f('guest', 'deny', [MAC])], MAC, undefined)).toEqual(['guest']);
  });

  it('skips switched-off access points and names an SSID once', () => {
    const off = { ...f('guest', 'deny', [MAC]), disabled: true };
    expect(macFilteredOf([f('main', 'disable', []), off], MAC, 'main')).toEqual([]);
    // Unknown SSID: a switched-off open access point is no way in.
    const offOpen = { ...f('spare', 'disable', []), disabled: true };
    expect(macFilteredOf([f('main', 'allow', [OTHER]), offOpen], MAC, undefined)).toEqual(['main']);
    // Two bands with the same SSID.
    const bands = [f('main', 'deny', [MAC]), { ...f('main', 'deny', [MAC]), section: 'main5', radio: 'radio1' }];
    expect(macFilteredOf(bands, MAC, 'main')).toEqual(['main']);
  });

  it('lists nothing without access points', () => {
    expect(macFilteredOf([], MAC, undefined)).toEqual([]);
  });
});
