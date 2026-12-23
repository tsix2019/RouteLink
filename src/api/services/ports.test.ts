import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UciSection } from '../uci';
import {
  buildPorts,
  getPorts,
  normalizeDuplex,
  normalizeSpeed,
  parseDeviceStatus,
  parseNetifdSpeed,
  parseSwconfigPortState,
  type RawNetDevice,
} from './ports';

const stats = (rx: number, tx: number) => ({
  rx_bytes: rx,
  tx_bytes: tx,
  rx_packets: rx / 1000,
  tx_packets: tx / 1000,
  rx_errors: 0,
  tx_errors: 1,
  rx_dropped: 2,
  tx_dropped: 0,
});

const sec = (name: string, type: string, values: Record<string, unknown>, index = 0): UciSection =>
  ({ '.name': name, '.type': type, '.index': index, ...values }) as UciSection;

describe('speed and duplex', () => {
  it('drops the kernel’s unknown speeds', () => {
    expect(normalizeSpeed(1000)).toBe(1000);
    expect(normalizeSpeed(2500)).toBe(2500);
    for (const v of [-1, 0, 65535, 4294967295, NaN, undefined, '1000']) expect(normalizeSpeed(v)).toBeUndefined();
  });

  it('reads duplex as a word or a flag', () => {
    expect(normalizeDuplex('full')).toBe('full');
    expect(normalizeDuplex('Half')).toBe('half');
    expect(normalizeDuplex('unknown')).toBeUndefined();
    expect(normalizeDuplex(true)).toBe('full');
  });

  it('parses netifd’s speed strings', () => {
    expect(parseNetifdSpeed('1000F')).toEqual({ speedMbps: 1000, duplex: 'full' });
    expect(parseNetifdSpeed('100H')).toEqual({ speedMbps: 100, duplex: 'half' });
    expect(parseNetifdSpeed('2500')).toEqual({ speedMbps: 2500, duplex: undefined });
    expect(parseNetifdSpeed('-1F')).toEqual({});
    expect(parseNetifdSpeed(undefined)).toEqual({});
  });
});

describe('network.device status', () => {
  it('reads carrier, speed and autoneg per device', () => {
    expect(
      parseDeviceStatus({
        lan1: { carrier: true, speed: '1000F', autoneg: true },
        lan2: { carrier: false, autoneg: true },
        junk: 3,
      }),
    ).toEqual({
      lan1: { carrier: true, speedMbps: 1000, duplex: 'full', autoneg: true },
      lan2: { carrier: false, autoneg: true },
    });
  });
});

describe('swconfig port state', () => {
  it('reads LuCI’s result list and ignores speed without link', () => {
    expect(
      parseSwconfigPortState({
        result: [
          { port: 0, link: true, speed: 1000, duplex: 'full', auto: true },
          { port: 1, link: false, speed: 0, duplex: 'half' },
          { port: 2, link: true, speed: 100, duplex: false },
          { link: true },
        ],
      }),
    ).toEqual([
      { port: 0, link: true, speedMbps: 1000, duplex: 'full', autoneg: true },
      { port: 1, link: false, speedMbps: undefined, duplex: undefined, autoneg: undefined },
      { port: 2, link: true, speedMbps: 100, duplex: undefined, autoneg: undefined },
    ]);
    expect(parseSwconfigPortState(null)).toEqual([]);
  });
});

describe('buildPorts', () => {
  // A DSA router: eth0 is the conduit behind wan and lan1…lan4.
  const dsaDevices: Record<string, RawNetDevice> = {
    lo: { devtype: 'ethernet', type: 772, up: true },
    eth0: { devtype: 'ethernet', type: 1, up: true, mtu: 1504, link: { speed: 1000, duplex: 'full', carrier: true } },
    wan: {
      devtype: 'dsa',
      type: 1,
      up: true,
      mtu: 1500,
      mac: '02:00:00:00:00:01',
      stats: stats(9_000_000, 1_000_000),
      link: { speed: 1000, duplex: 'full', carrier: true },
    },
    lan1: { devtype: 'dsa', type: 1, up: true, master: 'br-lan', link: { speed: 1000, duplex: 'full', carrier: true } },
    lan2: {
      devtype: 'dsa',
      type: 1,
      up: true,
      master: 'br-lan',
      link: { speed: -1, duplex: 'unknown', carrier: false },
    },
    lan3: { devtype: 'dsa', type: 1, up: false, master: 'br-lan', link: { carrier: false } },
    lan4: { devtype: 'dsa', type: 1, up: true, master: 'br-lan', link: { speed: 100, duplex: 'half', carrier: true } },
    'br-lan': { devtype: 'bridge', bridge: true, ports: ['lan1', 'lan2', 'lan3', 'lan4'], up: true },
    'br-lan.10': { devtype: 'vlan', type: 1, up: true },
    'phy0-ap0': { devtype: 'wlan', wireless: true, master: 'br-lan', up: true },
    'pppoe-wan': { type: 512, up: true },
    wg0: { devtype: 'wireguard', up: true },
  };
  const dsaNetwork = {
    br: sec('br', 'device', { name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] }, 1),
    lan: sec('lan', 'interface', { device: 'br-lan', proto: 'static' }, 2),
    guest: sec('guest', 'interface', { device: 'br-lan.10', proto: 'static' }, 3),
    wan: sec('wan', 'interface', { device: 'wan', proto: 'pppoe' }, 4),
    wan6: sec('wan6', 'interface', { device: '@wan', proto: 'dhcpv6' }, 5),
  };
  const dsaBoard = {
    network: {
      lan: { ports: ['lan1', 'lan2', 'lan3', 'lan4'], protocol: 'static' },
      wan: { device: 'wan', protocol: 'pppoe' },
    },
  };

  it('lists DSA ports with WAN first, hides the conduit and the virtual devices', () => {
    const ports = buildPorts({ devices: dsaDevices, board: dsaBoard, network: dsaNetwork });
    expect(ports.map((p) => p.id)).toEqual(['wan', 'lan1', 'lan2', 'lan3', 'lan4']);
    expect(ports[0]).toEqual({
      id: 'wan',
      device: 'wan',
      role: { kind: 'wan' },
      carrier: true,
      up: true,
      speedMbps: 1000,
      duplex: 'full',
      autoneg: undefined,
      mac: '02:00:00:00:00:01',
      mtu: 1500,
      counters: {
        rxBytes: 9_000_000,
        txBytes: 1_000_000,
        rxPackets: 9000,
        txPackets: 1000,
        rxErrors: 0,
        txErrors: 1,
        rxDropped: 2,
        txDropped: 0,
      },
      bridge: undefined,
      interfaces: ['wan', 'wan6'],
    });
    expect(ports[1]).toMatchObject({ role: { kind: 'lan', index: 1 }, bridge: 'br-lan', interfaces: ['lan', 'guest'] });
    // No link: no speed even if the driver reports one.
    expect(ports[2]).toMatchObject({ carrier: false, speedMbps: undefined, duplex: undefined });
    expect(ports[3]).toMatchObject({ up: false, carrier: false });
    expect(ports[4]).toMatchObject({ role: { kind: 'lan', index: 4 }, speedMbps: 100, duplex: 'half' });
  });

  it('fills autoneg and a missing speed from network.device status', () => {
    const devices = { ...dsaDevices, lan1: { ...dsaDevices.lan1, link: { carrier: true } } };
    const ports = buildPorts({
      devices,
      board: dsaBoard,
      network: dsaNetwork,
      status: parseDeviceStatus({ lan1: { carrier: true, speed: '2500F', autoneg: true } }),
    });
    expect(ports.find((p) => p.id === 'lan1')).toMatchObject({ speedMbps: 2500, duplex: 'full', autoneg: true });
  });

  it('numbers LAN ports by name without board.json and by the interface that uses them', () => {
    const ports = buildPorts({
      devices: {
        eth0: { devtype: 'ethernet', type: 1, up: true, master: 'br-lan', link: { carrier: true } },
        eth1: { devtype: 'ethernet', type: 1, up: true, link: { carrier: true } },
        eth2: { devtype: 'ethernet', type: 1, up: true, master: 'br-lan', link: { carrier: true } },
        eth3: { devtype: 'ethernet', type: 1, up: true, link: { carrier: false } },
      },
      network: {
        br: sec('br', 'device', { name: 'br-lan', type: 'bridge', ports: ['eth0', 'eth2'] }, 0),
        lan: sec('lan', 'interface', { device: 'br-lan' }, 1),
        wan: sec('wan', 'interface', { device: 'eth1' }, 2),
      },
    });
    expect(ports.map((p) => [p.id, p.role])).toEqual([
      ['eth1', { kind: 'wan' }],
      ['eth0', { kind: 'lan', index: 1 }],
      ['eth2', { kind: 'lan', index: 2 }],
      ['eth3', { kind: 'other' }],
    ]);
  });

  it('a single LAN port has no number', () => {
    const ports = buildPorts({
      devices: { eth0: { type: 1, up: true }, eth1: { type: 1, up: true } },
      board: { network: { lan: { device: 'eth1' }, wan: { device: 'eth0' } } },
    });
    expect(ports.map((p) => p.role)).toEqual([{ kind: 'wan' }, { kind: 'lan' }]);
  });

  it('shows swconfig switch ports with their state and VLAN interfaces, not the CPU device', () => {
    const ports = buildPorts({
      devices: {
        eth0: { devtype: 'ethernet', type: 1, up: true, link: { speed: 1000, duplex: 'full', carrier: true } },
        'eth0.1': { devtype: 'vlan', type: 1, up: true },
        'eth0.2': { devtype: 'vlan', type: 1, up: true },
      },
      board: {
        switch: {
          switch0: {
            enable: true,
            ports: [
              { num: 0, device: 'eth0', need_tag: false },
              { num: 1, role: 'lan', index: 1 },
              { num: 2, role: 'lan', index: 2 },
              { num: 3, role: 'wan' },
            ],
          },
        },
        network: { lan: { device: 'eth0.1' }, wan: { device: 'eth0.2' } },
      },
      network: {
        sw: sec('sw', 'switch', { name: 'switch0', reset: '1', enable_vlan: '1' }, 0),
        v1: sec('v1', 'switch_vlan', { device: 'switch0', vlan: '1', ports: '1 2 0t' }, 1),
        v2: sec('v2', 'switch_vlan', { device: 'switch0', vlan: '2', ports: '3 0t' }, 2),
        lan: sec('lan', 'interface', { device: 'eth0.1' }, 3),
        wan: sec('wan', 'interface', { device: 'eth0.2' }, 4),
      },
      switches: {
        switch0: parseSwconfigPortState({
          result: [
            { port: 1, link: true, speed: 100, duplex: 'half' },
            { port: 2, link: false },
            { port: 3, link: true, speed: 1000, duplex: 'full' },
          ],
        }),
      },
    });
    expect(ports.map((p) => [p.id, p.role, p.carrier, p.speedMbps, p.duplex, p.interfaces])).toEqual([
      ['switch0:3', { kind: 'wan' }, true, 1000, 'full', ['wan']],
      ['switch0:1', { kind: 'lan', index: 1 }, true, 100, 'half', ['lan']],
      ['switch0:2', { kind: 'lan', index: 2 }, false, undefined, undefined, ['lan']],
    ]);
    expect(ports[0].counters).toBeUndefined();
    expect(ports[0].switchPort).toEqual({ switch: 'switch0', port: 3 });
  });
});

describe.each(['openwrt-23.05.6', 'openwrt-24.10.8', 'openwrt-25.12.5'])('getPorts on %s (QEMU recordings)', (set) => {
  it('finds the WAN and the bridged LAN ports', async () => {
    const ports = await getPorts(new FixtureConnection(set));
    expect(ports.map((p) => [p.id, p.role])).toEqual([
      ['eth1', { kind: 'wan' }],
      ['eth0', { kind: 'lan', index: 1 }],
      ['eth2', { kind: 'lan', index: 2 }],
      ['eth3', { kind: 'lan', index: 3 }],
    ]);
    expect(ports[0].interfaces).toEqual(['wan', 'wan6']);
    expect(ports[1]).toMatchObject({ bridge: 'br-lan', interfaces: ['lan'], carrier: true, mtu: 1500 });
    // QEMU's virtio NICs report no speed.
    expect(ports[1].speedMbps).toBeUndefined();
    expect(ports[1].counters!.rxBytes).toBeGreaterThan(0);
    // LuCI grants network.device status from 25.12 only.
    expect(ports[1].autoneg).toBe(set === 'openwrt-25.12.5' ? false : undefined);
  });
});

it('getPorts tolerates missing extras and fails without the device list', async () => {
  const conn = new FixtureConnection('openwrt-24.10.8')
    .override('luci-rpc.getBoardJSON', fail('PERMISSION_DENIED'))
    .override('uci.get.network', fail('PERMISSION_DENIED'));
  expect((await getPorts(conn)).map((p) => p.id)).toEqual(['eth0', 'eth1', 'eth2', 'eth3']);
  await expect(
    getPorts(
      new FixtureConnection('openwrt-24.10.8').override('luci-rpc.getNetworkDevices', fail('PERMISSION_DENIED')),
    ),
  ).rejects.toThrow();
});

it('asks each swconfig switch for its port state', async () => {
  const conn = new FixtureConnection('openwrt-24.10.8')
    .override(
      'luci-rpc.getBoardJSON',
      ok({
        switch: {
          switch0: {
            ports: [
              { num: 0, device: 'eth0' },
              { num: 1, role: 'lan' },
            ],
          },
        },
      }),
    )
    .override('luci.getSwconfigPortState', ok({ result: [{ port: 1, link: true, speed: 1000, duplex: 'full' }] }));
  const ports = await getPorts(conn);
  expect(conn.calls.find((c) => c.method === 'getSwconfigPortState')?.params).toEqual({ switch: 'switch0' });
  expect(ports.find((p) => p.id === 'switch0:1')).toMatchObject({ carrier: true, speedMbps: 1000 });
  expect(ports.some((p) => p.id === 'eth0')).toBe(false);
});
