import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UciSection } from '../uci';
import { buildLedger, checkStaticIp, getDhcpLedger, type LedgerInputs } from './dhcp-ledger';

const sec = (name: string, type: string, values: Record<string, string | string[]>): UciSection => ({
  '.name': name,
  '.type': type,
  ...values,
});
const mac = (n: number) => `02:00:00:00:00:${n.toString(16).toUpperCase().padStart(2, '0')}`;
const [M1, M2, M3, M4, M5, M6] = [1, 2, 3, 4, 5, 6].map(mac);

const network: Record<string, UciSection> = {
  lan: sec('lan', 'interface', { proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' }),
  guest: sec('guest', 'interface', { proto: 'static', ipaddr: ['192.168.10.1/24'] }),
  wan: sec('wan', 'interface', { proto: 'dhcp' }),
};
const lanPool = (extra: Record<string, string> = {}) =>
  sec('lan', 'dhcp', { interface: 'lan', start: '100', limit: '50', leasetime: '12h', ...extra });
const wanPool = sec('wan', 'dhcp', { interface: 'wan', ignore: '1' });
const host = (name: string, macs: string | string[], ip: string) => sec(`cfg_${name}`, 'host', { name, mac: macs, ip });
const lease = (m: string, ip: string, expires: number | boolean = 3600, hostname?: string) => ({
  macaddr: m.toLowerCase(),
  ipaddr: ip,
  expires,
  hostname,
});
const neigh = (ip: string, m: string, state = 'REACHABLE') => ({ ip, mac: m.toLowerCase(), dev: 'br-lan', state });

/** A LAN pool of 192.168.1.100–149 plus the given host sections, unless `dhcp` is given whole. */
function build(p: Partial<LedgerInputs> & { hosts?: UciSection[] } = {}) {
  const { hosts = [], ...rest } = p;
  return buildLedger({
    network,
    dhcp: Object.fromEntries([lanPool(), wanPool, ...hosts].map((s) => [s['.name'], s])),
    leases: [],
    hints: {},
    neighbors: [],
    ...rest,
  });
}

describe('buildLedger: pools', () => {
  it('one pool per LAN with DHCP; the WAN (ignore) and interfaces without an address are skipped', () => {
    const l = build({
      dhcp: {
        lan: lanPool(),
        wan: wanPool,
        guest: sec('guest', 'dhcp', { interface: 'guest', start: '10', limit: '300' }),
        vpn: sec('vpn', 'dhcp', { interface: 'wg0' }),
      },
    });
    expect(
      l.pools.map((p) => [p.iface, p.section, p.routerIp, p.subnet, p.first, p.last, p.size, p.leasetime]),
    ).toEqual([
      ['lan', 'lan', '192.168.1.1', '192.168.1.0/24', '192.168.1.100', '192.168.1.149', 50, '12h'],
      // The range stops below the broadcast address, as OpenWrt's ipcalc.sh does.
      ['guest', 'guest', '192.168.10.1', '192.168.10.0/24', '192.168.10.10', '192.168.10.254', 245, '12h'],
    ]);
  });

  it('uses the defaults of start 100 and limit 150', () => {
    const l = build({ dhcp: { lan: sec('lan', 'dhcp', { interface: 'lan' }) } });
    expect(l.pools[0]).toMatchObject({ first: '192.168.1.100', last: '192.168.1.249', size: 150, dynamic: true });
  });

  it('usage counts active dynamic leases inside the range', () => {
    const l = build({
      hosts: [host('nas', M5, '192.168.1.120')],
      leases: [
        lease(M1, '192.168.1.100'),
        lease(M2, '192.168.1.101', false), // no expiry
        lease(M3, '192.168.1.102', 0), // expired
        lease(M4, '192.168.1.20'), // outside the range
        lease(M5, '192.168.1.120'), // the NAS's own reservation
      ],
    });
    expect(l.pools[0]).toMatchObject({ used: 2, usage: 0.04 });
  });

  it('a static-only pool (dynamicdhcp 0) has no usage and no in-range notes', () => {
    const l = build({ dhcp: { lan: lanPool({ dynamicdhcp: '0' }), nas: host('nas', M1, '192.168.1.120') } });
    expect(l.pools[0].dynamic).toBe(false);
    expect(l.pools[0].usage).toBeUndefined();
    expect(l.pools[0].issues).toEqual([]);
  });
});

describe('buildLedger: addresses', () => {
  it('merges static, lease and neighbour sightings of one address and MAC, sorted by address', () => {
    const l = build({
      hosts: [host('NAS', M1, '192.168.1.10')],
      leases: [
        lease(M1, '192.168.1.10', 7200, 'nas-box'),
        lease(M2, '192.168.1.100', false, '*'),
        lease(M3, '192.168.1.9', 600, 'printer.lan'),
      ],
      hints: { [M2]: { name: 'phone.lan' }, [M4.toLowerCase()]: { name: 'tv' } },
      neighbors: [
        neigh('192.168.1.10', M1),
        neigh('192.168.1.30', M4),
        neigh('192.168.1.31', M6, 'FAILED'),
        neigh('10.9.0.2', M6),
      ],
    });
    expect(l.pools[0].entries).toEqual([
      { ip: '192.168.1.9', mac: M3, hostname: 'printer', sources: ['lease'], leaseSec: 600, inPool: false },
      {
        ip: '192.168.1.10',
        mac: M1,
        hostname: 'NAS',
        sources: ['static', 'lease', 'neighbor'],
        leaseSec: 7200,
        hostSection: 'cfg_NAS',
        inPool: false,
      },
      { ip: '192.168.1.30', mac: M4, hostname: 'tv', sources: ['neighbor'], inPool: false },
      { ip: '192.168.1.100', mac: M2, hostname: 'phone', sources: ['lease'], leaseSec: null, inPool: true },
    ]);
    expect(l.neighborsChecked).toBe(true);
  });

  it('knows when the neighbour table could not be read', () => {
    expect(build({ neighbors: undefined }).neighborsChecked).toBe(false);
  });
});

describe('buildLedger: conflicts', () => {
  it('a reserved address that another MAC holds with a lease or answers for', () => {
    const l = build({
      hosts: [host('a', M1, '192.168.1.20'), host('b', M2, '192.168.1.21')],
      leases: [lease(M3, '192.168.1.20')],
      neighbors: [neigh('192.168.1.21', M4)],
    });
    expect(l.pools[0].issues).toEqual([
      { kind: 'static-taken', level: 'danger', ip: '192.168.1.20', mac: M1, others: [M3], via: 'lease' },
      { kind: 'static-taken', level: 'danger', ip: '192.168.1.21', mac: M2, others: [M4], via: 'neighbor' },
    ]);
  });

  it('the device’s own lease and neighbour entry, and its other network cards, are no conflict', () => {
    const l = build({
      hosts: [host('pc', [M1, M2], '192.168.1.20')],
      leases: [lease(M1, '192.168.1.20')],
      neighbors: [neigh('192.168.1.20', M2)],
    });
    expect(l.pools[0].issues).toEqual([]);
    expect(l.pools[0].entries.map((e) => [e.mac, e.sources])).toEqual([
      [M1, ['static', 'lease']],
      [M2, ['static', 'neighbor']],
    ]);
  });

  it('two reservations of one address are reported once', () => {
    const l = build({ hosts: [host('a', M1, '192.168.1.20'), host('b', M2, '192.168.1.20')] });
    expect(l.pools[0].issues).toEqual([
      { kind: 'static-duplicate', level: 'danger', ip: '192.168.1.20', mac: M1, others: [M2] },
    ]);
  });

  it('flags network, broadcast and router addresses; reservations outside every DHCP subnet are unplaced', () => {
    const l = build({
      hosts: [
        host('a', M1, '10.9.0.20'),
        host('b', M2, '192.168.1.0'),
        host('c', M3, '192.168.1.255'),
        host('d', M4, '192.168.1.1'),
      ],
    });
    expect(l.unplaced).toEqual([{ kind: 'static-outside', level: 'danger', ip: '10.9.0.20', mac: M1, others: [] }]);
    expect(l.pools[0].issues.map((i) => [i.kind, i.ip])).toEqual([
      ['static-reserved', '192.168.1.0'],
      ['static-reserved', '192.168.1.255'],
      ['static-reserved', '192.168.1.1'],
    ]);
  });

  it('a reservation inside the dynamic range is only a note', () => {
    const l = build({ hosts: [host('a', M1, '192.168.1.120')] });
    expect(l.pools[0].issues).toEqual([
      { kind: 'static-in-pool', level: 'info', ip: '192.168.1.120', mac: M1, others: [] },
    ]);
  });

  it('skips host sections without a usable address or MAC', () => {
    const l = build({
      hosts: [
        sec('cfg_x', 'host', { name: 'x', mac: M1 }),
        sec('cfg_y', 'host', { mac: M2, ip: 'ignore' }),
        sec('cfg_z', 'host', { mac: 'nope', ip: '192.168.1.40' }),
      ],
    });
    expect(l.statics).toEqual([]);
  });
});

describe('checkStaticIp', () => {
  const ledger = () =>
    build({
      hosts: [host('NAS', M1, '192.168.1.10')],
      leases: [lease(M2, '192.168.1.100')],
      neighbors: [neigh('192.168.1.30', M3)],
    });

  it('a free address is fine, and so is the device’s own lease or reservation', () => {
    const l = ledger();
    expect(checkStaticIp(l, '192.168.1.50', M4)).toBeNull();
    expect(checkStaticIp(l, '192.168.1.100', M2.toLowerCase())).toBeNull();
    expect(checkStaticIp(l, ' 192.168.1.10 ', M1)).toBeNull();
    // Inside the dynamic range: dnsmasq won't lease a reserved address to anyone else.
    expect(checkStaticIp(l, '192.168.1.120', M4)).toBeNull();
  });

  it('reports what the ledger rules find for the new address', () => {
    const l = ledger();
    expect(checkStaticIp(l, '192.168.1.100', M4)).toMatchObject({
      kind: 'static-taken',
      via: 'lease',
      mac: M4,
      others: [M2],
    });
    expect(checkStaticIp(l, '192.168.1.30', M4)).toMatchObject({ kind: 'static-taken', via: 'neighbor', others: [M3] });
    expect(checkStaticIp(l, '192.168.1.10', M4)).toMatchObject({ kind: 'static-duplicate', others: [M1] });
    expect(checkStaticIp(l, '10.9.0.5', M4)).toMatchObject({ kind: 'static-outside' });
    expect(checkStaticIp(l, '192.168.1.1', M4)).toMatchObject({ kind: 'static-reserved' });
  });

  it('moving a reservation does not conflict with its old address', () => {
    expect(checkStaticIp(ledger(), '192.168.1.11', M1)).toBeNull();
  });

  it('ignores input that is not an address or MAC', () => {
    expect(checkStaticIp(ledger(), '192.168.1', M4)).toBeNull();
    expect(checkStaticIp(ledger(), '192.168.1.50', 'nope')).toBeNull();
  });
});

describe('getDhcpLedger', () => {
  it('reads pools, leases, host names and the neighbour table in one batch (24.10)', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8').override(
      'luci-rpc.getDHCPLeases',
      ok({ dhcp_leases: [lease(M1, '192.168.1.120', 3600, 'laptop')], dhcp6_leases: [] }),
    );
    const l = await getDhcpLedger(conn);
    expect(conn.calls.map((c) => `${c.object}.${c.method}`)).toEqual([
      'uci.get',
      'uci.get',
      'luci-rpc.getDHCPLeases',
      'luci-rpc.getHostHints',
      'file.exec',
    ]);
    expect(l.pools).toEqual([
      expect.objectContaining({
        iface: 'lan',
        subnet: '192.168.1.0/24',
        first: '192.168.1.100',
        last: '192.168.1.249',
        size: 150,
        used: 1,
      }),
    ]);
    // The fixture's neighbour table: one LAN host, two on the WAN side (left out), one FAILED.
    expect(l.pools[0].entries.map((e) => [e.ip, e.mac, e.sources, e.hostname])).toEqual([
      ['192.168.1.2', '52:55:C0:A8:01:02', ['neighbor'], 'rl-test-37338'],
      ['192.168.1.120', M1, ['lease'], 'laptop'],
    ]);
  });

  it('reads a CIDR-list LAN (25.12) and copes without the neighbour table', async () => {
    const conn = new FixtureConnection('openwrt-25.12.5').override(
      'file.exec.sbin-ip-4-neigh-show',
      fail('PERMISSION_DENIED'),
    );
    const l = await getDhcpLedger(conn);
    expect(l.pools[0]).toMatchObject({ iface: 'lan', subnet: '192.168.1.0/24', size: 150 });
    expect(l.neighborsChecked).toBe(false);
  });

  it('fails when the DHCP config cannot be read', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8').override('uci.get.dhcp', fail('PERMISSION_DENIED'));
    await expect(getDhcpLedger(conn)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
