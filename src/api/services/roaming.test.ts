import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import {
  fastRoamingOf,
  getRoamingStatus,
  isMobilityDomain,
  parseDawn,
  parseMeshPeers,
  parseUsteer,
  roamingChanges,
  type RoamingNetwork,
} from './roaming';

const net = (extra: Partial<RoamingNetwork> = {}): RoamingNetwork => ({
  section: 'default_radio1',
  radio: 'radio1',
  band: '5G',
  ssid: 'Home',
  encryption: 'sae-mixed',
  key: 'secret-pass',
  up: true,
  disabled: false,
  ...fastRoamingOf({ encryption: extra.encryption ?? 'sae-mixed' }),
  ...extra,
});

describe('fastRoamingOf', () => {
  it("applies OpenWrt's defaults", () => {
    expect(fastRoamingOf({ encryption: 'psk2' })).toEqual({
      ft: false,
      mobilityDomain: undefined,
      ftOverDs: false,
      ftPskGenerateLocal: true,
      rrm: false,
      btm: false,
    });
    expect(fastRoamingOf({ encryption: 'wpa2' }).ftPskGenerateLocal).toBe(false);
  });

  it('reads the configured options', () => {
    expect(
      fastRoamingOf({
        encryption: 'psk2',
        ieee80211r: '1',
        mobility_domain: 'A1B2',
        ft_over_ds: '1',
        ft_psk_generate_local: '0',
        ieee80211k: '1',
        bss_transition: '1',
      }),
    ).toEqual({ ft: true, mobilityDomain: 'a1b2', ftOverDs: true, ftPskGenerateLocal: false, rrm: true, btm: true });
  });
});

describe('isMobilityDomain', () => {
  it('takes 4 hex digits only', () => {
    expect(isMobilityDomain('a1B2')).toBe(true);
    expect(isMobilityDomain('a1b')).toBe(false);
    expect(isMobilityDomain('a1bz')).toBe(false);
  });
});

describe('roamingChanges', () => {
  it('stages only what differs', () => {
    expect(roamingChanges(net(), { ft: true, mobilityDomain: 'A1B2', ftOverDs: false, rrm: true, btm: true })).toEqual([
      {
        object: 'uci',
        method: 'set',
        params: {
          config: 'wireless',
          section: 'default_radio1',
          values: { ieee80211r: '1', mobility_domain: 'a1b2', ieee80211k: '1', bss_transition: '1' },
        },
      },
    ]);
    expect(roamingChanges(net({ ft: true, rrm: true }), { ft: true, rrm: true, mobilityDomain: null })).toEqual([]);
  });

  it('removes the mobility domain to go back to the default', () => {
    const calls = roamingChanges(net({ ft: true, mobilityDomain: 'c3d4' }), { mobilityDomain: null });
    expect(calls).toEqual([
      expect.objectContaining({ method: 'delete', params: expect.objectContaining({ option: 'mobility_domain' }) }),
    ]);
  });

  it('leaves the FT options alone when switching FT off', () => {
    expect(roamingChanges(net({ ft: true }), { ft: false, mobilityDomain: 'beef', ftOverDs: true })).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ values: { ieee80211r: '0' } }) }),
    ]);
  });

  it('rejects an invalid mobility domain', () => {
    expect(() => roamingChanges(net(), { ft: true, mobilityDomain: 'xyz' })).toThrow(/mobility domain/);
  });
});

describe('steering daemons', () => {
  it('counts usteer nodes, peers and clients', () => {
    expect(
      parseUsteer(
        true,
        { 'hostapd.phy0-ap0': {}, 'hostapd.phy1-ap0': {} },
        { '192.168.1.2#hostapd.phy1-ap0': {} },
        { '192.168.1.2': {} },
        { 'hostapd.phy0-ap0': { 'aa:bb:cc:00:00:01': {} }, 'hostapd.phy1-ap0': { 'aa:bb:cc:00:00:02': {} } },
      ),
    ).toEqual({ name: 'usteer', installed: true, running: true, nodes: 3, peers: 1, clients: 2 });
    expect(parseUsteer(true, undefined, undefined, undefined, undefined)).toEqual({
      name: 'usteer',
      installed: true,
      running: false,
    });
  });

  it('counts DAWN access points and clients', () => {
    expect(
      parseDawn(true, {
        Home: { 'aa:00:00:00:00:01': { clients: { 'bb:00:00:00:00:01': {} } }, 'aa:00:00:00:00:02': { clients: {} } },
      }),
    ).toEqual({ name: 'dawn', installed: true, running: true, nodes: 2, peers: 1, clients: 1 });
    expect(parseDawn(false, undefined).running).toBe(false);
  });

  it('reads mesh peers from iwinfo', () => {
    expect(parseMeshPeers({ results: [{ mac: 'aa:bb:cc:dd:ee:ff', signal: -61, inactive: 40, rx: { rate: 866 } }] }))
      .toEqual([{ mac: 'AA:BB:CC:DD:EE:FF', signal: -61, inactiveMs: 40, rxRate: 866, txRate: undefined }]);
  });
});

describe('getRoamingStatus', () => {
  const wireless = {
    radio0: { '.name': 'radio0', '.type': 'wifi-device', band: '2g', channel: 'auto', htmode: 'HE20' },
    radio1: { '.name': 'radio1', '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80' },
    default_radio0: {
      '.name': 'default_radio0',
      '.type': 'wifi-iface',
      device: 'radio0',
      mode: 'ap',
      ssid: 'Home',
      encryption: 'psk2',
      key: 'secret-pass',
      ieee80211r: '1',
    },
    mesh0: {
      '.name': 'mesh0',
      '.type': 'wifi-iface',
      device: 'radio1',
      mode: 'mesh',
      mesh_id: 'backhaul',
      encryption: 'sae',
    },
  };
  const devices = {
    radio0: {
      up: true,
      config: { band: '2g', channel: 'auto' },
      interfaces: [{ section: 'default_radio0', ifname: 'phy0-ap0', config: { mode: 'ap' } }],
    },
    radio1: {
      up: true,
      config: { band: '5g', channel: '36' },
      interfaces: [{ section: 'mesh0', ifname: 'phy1-mesh0', config: { mode: 'mesh' } }],
    },
  };

  it('reads networks, the channel in use, mesh peers and support without steering daemons', async () => {
    const conn = new FixtureConnection('handmade')
      .override('luci-rpc.getWirelessDevices', ok(devices))
      .override('uci.get', (c) => (c.params?.config === 'wireless' ? ok({ values: wireless }) : fail('NOT_FOUND')))
      .override('luci.getFeatures', ok({ hostapd: { '11r': false } }))
      .override('usteer.local_info', fail('NOT_FOUND'))
      .override('usteer.remote_info', fail('NOT_FOUND'))
      .override('usteer.remote_hosts', fail('NOT_FOUND'))
      .override('usteer.connected_clients', fail('NOT_FOUND'))
      .override('dawn.get_network', fail('NOT_FOUND'))
      .override('iwinfo.info', ok({ channel: 6 }))
      .override('iwinfo.assoclist', ok({ results: [{ mac: '94:83:c4:00:01:12', signal: -60 }] }))
      .override('hostapd.phy0-ap0.get_features', ok({ ht_supported: true }));
    const s = await getRoamingStatus(conn);
    expect(s.radios.map((r) => [r.name, r.channel, r.ifnames])).toEqual([
      ['radio0', 6, ['phy0-ap0']],
      ['radio1', 36, []],
    ]);
    expect(s.networks).toEqual([expect.objectContaining({ section: 'default_radio0', ft: true, band: '2.4G' })]);
    expect(s.mesh).toEqual([
      expect.objectContaining({ meshId: 'backhaul', up: true, forwarding: true, peers: [expect.objectContaining({ signal: -60 })] }),
    ]);
    expect(s.steering.map((d) => [d.name, d.installed, d.running])).toEqual([
      ['usteer', false, false],
      ['dawn', false, false],
    ]);
    expect(s.support).toEqual({ ft: false, hostapd: true });
  });
});
