import { DemoApConnection, DemoConnection, DEMO_AP_ID, DEMO_AP_NAME, DEMO_ROUTER_ID } from '@/api/connection/demo/connection';
import type { Client } from '@/api/services/clients';
import { fastRoamingOf, getRoamingStatus, type RoamingNetwork, type RoamingStatus } from '@/api/services/roaming';
import { stageAndApply } from '@/api/uci';

import { alignPlan, currentTarget, recommendedTarget, ssidGroups, type RouterRoaming } from './consistency';
import { apRadios, suggestions } from './overview';

const net = (section: string, band: RoamingNetwork['band'], extra: Record<string, unknown> = {}): RoamingNetwork => ({
  section,
  radio: band === '5G' ? 'radio1' : 'radio0',
  band,
  ssid: 'Home',
  encryption: 'sae-mixed',
  key: 'secret-pass',
  ifname: band === '5G' ? 'phy1-ap0' : 'phy0-ap0',
  up: true,
  disabled: false,
  ...fastRoamingOf({ encryption: 'sae-mixed', ...extra }),
  ...(extra as Partial<RoamingNetwork>),
});

const status = (networks: RoamingNetwork[], extra: Partial<RoamingStatus> = {}): RoamingStatus => ({
  radios: [],
  networks,
  mesh: [],
  steering: [],
  support: { ft: true, hostapd: true },
  ...extra,
});

const FT = { ieee80211r: '1', ieee80211k: '1', bss_transition: '1' };

describe('ssidGroups', () => {
  it('finds what keeps an SSID from roaming between APs', () => {
    const routers: RouterRoaming[] = [
      { routerId: 'gw', name: 'Gateway', status: status([net('a', '5G', { ...FT, mobility_domain: 'a1b2' })]) },
      {
        routerId: 'ap',
        name: 'Study',
        status: status([net('b', '5G', { ieee80211r: '1', mobility_domain: 'c3d4', key: 'other-pass' })]),
      },
    ];
    const [g] = ssidGroups(routers);
    expect(g).toMatchObject({ ssid: 'Home', routers: 2, ft: 'on', rrm: 'partial', btm: 'partial' });
    expect(g.issues).toEqual(['key-mismatch', 'md-mismatch', 'rrm-partial', 'btm-partial']);
  });

  it('accepts the SSID-derived mobility domain everywhere, and leaves single networks out', () => {
    const routers: RouterRoaming[] = [
      { routerId: 'gw', name: 'Gateway', status: status([net('a', '5G', FT), { ...net('x', '2.4G'), ssid: 'Solo' }]) },
      { routerId: 'ap', name: 'Study', status: status([net('b', '5G', FT)]) },
    ];
    const groups = ssidGroups(routers);
    expect(groups.map((g) => g.ssid)).toEqual(['Home']);
    expect(groups[0].issues).toEqual([]);
  });

  it('flags routers whose hostapd cannot do 802.11r', () => {
    const routers: RouterRoaming[] = [
      { routerId: 'gw', name: 'Gateway', status: status([net('a', '5G')]) },
      { routerId: 'ap', name: 'Old', status: status([net('b', '5G')], { support: { ft: false, hostapd: false } }) },
    ];
    const [g] = ssidGroups(routers);
    expect(g.issues).toEqual(['ft-unsupported']);
    expect(recommendedTarget(g)).toMatchObject({ ft: false, rrm: false, btm: false });
  });
});

describe('alignPlan', () => {
  const routers: RouterRoaming[] = [
    { routerId: 'gw', name: 'Gateway', status: status([net('a', '5G', { ...FT, mobility_domain: 'a1b2' })]) },
    { routerId: 'ap', name: 'Study', status: status([net('b', '5G'), net('c', '2.4G')]) },
  ];

  it('changes only the routers that differ, the phone’s router last, all with rollback', () => {
    const [g] = ssidGroups(routers);
    const target = recommendedTarget(g);
    expect(target).toEqual({ ft: true, mobilityDomain: 'a1b2', ftOverDs: false, ftPskGenerateLocal: true, rrm: true, btm: true });
    const plan = alignPlan(g, target, (id) => id === 'ap');
    expect(plan).toEqual([
      expect.objectContaining({ routerId: 'ap', sections: ['b', 'c'], mode: 'rollback' }),
    ]);
    expect(plan[0].changes[0]).toMatchObject({
      params: { values: { ieee80211r: '1', mobility_domain: 'a1b2', ieee80211k: '1', bss_transition: '1' } },
    });
  });

  it('starts the form from the current settings', () => {
    const [g] = ssidGroups(routers);
    expect(currentTarget(g)).toMatchObject({ ft: false, mobilityDomain: 'a1b2', rrm: false });
  });
});

describe('overview and suggestions', () => {
  const radio = (name: string, band: '2.4G' | '5G', channel: number, htmode: string, ifnames: string[]) => ({
    name,
    band,
    channel,
    configured: String(channel),
    htmode,
    disabled: false,
    ifnames,
  });
  const client = (mac: string, signal: number, ifname: string, routerId?: string): Client => ({
    mac,
    name: mac,
    vendor: null,
    randomizedMac: false,
    ipv6: [],
    online: true,
    onlineSource: 'wifi',
    connection: 'wifi',
    isStatic: false,
    isBlocked: false,
    wifi: { ifname, ssid: 'Home', band: ifname === 'phy1-ap0' ? '5G' : '2.4G', signal, inactiveMs: 10 },
    ap: routerId ? { routerId, name: routerId } : undefined,
  });

  it('puts every client on its AP and suggests channel and roaming fixes', () => {
    const routers: RouterRoaming[] = [
      {
        routerId: 'gw',
        name: 'Gateway',
        status: status([net('a', '5G')], {
          radios: [radio('radio0', '2.4G', 6, 'HE20', ['phy0-ap0']), radio('radio1', '5G', 36, 'HE80', ['phy1-ap0'])],
          steering: [{ name: 'usteer', installed: true, running: false }],
        }),
      },
      {
        routerId: 'ap',
        name: 'Study',
        status: status([net('b', '5G')], {
          radios: [radio('radio0', '2.4G', 1, 'HE40', ['phy0-ap0']), radio('radio1', '5G', 44, 'HE80', ['phy1-ap0'])],
        }),
      },
    ];
    const clients = [
      client('AA:00:00:00:00:01', -50, 'phy1-ap0'),
      client('AA:00:00:00:00:02', -80, 'phy1-ap0', 'ap'),
      client('AA:00:00:00:00:03', -60, 'phy0-ap0', 'gw'),
    ];
    const radios = apRadios(routers, clients, 'gw');
    expect(radios.map((r) => [r.key, r.clients.map((c) => c.mac), r.weak])).toEqual([
      ['gw/radio0', ['AA:00:00:00:00:03'], 0],
      ['gw/radio1', ['AA:00:00:00:00:01'], 0],
      ['ap/radio0', [], 0],
      ['ap/radio1', ['AA:00:00:00:00:02'], 1],
    ]);
    const tips = suggestions(routers, radios, ssidGroups(routers));
    expect(tips).toEqual([
      // 36 and 44 at 80 MHz are the same block.
      { kind: 'overlap', band: '2.4G', aps: ['Gateway', 'Study'], channels: [6, 1] },
      { kind: 'overlap', band: '5G', aps: ['Gateway', 'Study'], channels: [36, 44] },
      { kind: 'weak-clients', ap: 'Study · 5G', count: 1 },
      { kind: 'enable-fast-roaming', ssid: 'Home' },
      { kind: 'add-steering' },
    ]);
  });
});

describe('the demo network group', () => {
  const NOW = 1_800_000_000_000;
  const demo = () => {
    const conn = new DemoConnection(2026, () => NOW, 0);
    return { conn, ap: new DemoApConnection(conn) };
  };
  const read = async (conn: DemoConnection, ap: DemoApConnection): Promise<RouterRoaming[]> => [
    { routerId: DEMO_ROUTER_ID, name: 'RouteLink Demo', status: await getRoamingStatus(conn) },
    { routerId: DEMO_AP_ID, name: DEMO_AP_NAME, status: await getRoamingStatus(ap) },
  ];

  it('has two APs with roaming to fix, usteer and an 802.11s backhaul', async () => {
    const { conn, ap } = demo();
    const routers = await read(conn, ap);
    for (const r of routers) {
      expect(r.status!.support).toEqual({ ft: true, hostapd: true });
      expect(r.status!.mesh).toEqual([
        expect.objectContaining({ meshId: 'RouteLink-Mesh', up: true, peers: [expect.objectContaining({ signal: expect.any(Number) })] }),
      ]);
      expect(r.status!.steering[0]).toMatchObject({ name: 'usteer', running: true, nodes: 4, peers: 1 });
    }
    const groups = ssidGroups(routers);
    expect(groups.map((g) => [g.ssid, g.issues])).toEqual([
      ['RouteLink', ['encryption-mismatch', 'ft-partial', 'rrm-partial', 'btm-partial']],
      ['RouteLink-5G', ['md-mismatch', 'btm-partial']],
    ]);
    const radios = apRadios(routers, [], DEMO_ROUTER_ID);
    expect(suggestions(routers, radios, groups)).toEqual(
      expect.arrayContaining([
        { kind: 'same-channel', band: '5G', channel: 36, aps: ['RouteLink Demo', DEMO_AP_NAME] },
        expect.objectContaining({ kind: 'overlap', band: '2.4G' }),
        { kind: 'roaming-mismatch', ssid: 'RouteLink-5G' },
      ]),
    );
  });

  it('aligns the 5 GHz SSID: afterwards both APs agree', async () => {
    const { conn, ap } = demo();
    const g = ssidGroups(await read(conn, ap)).find((x) => x.ssid === 'RouteLink-5G')!;
    const plan = alignPlan(g, recommendedTarget(g), () => false);
    expect(plan.map((s) => s.routerId)).toEqual([DEMO_AP_ID]);
    await stageAndApply(ap, plan[0].changes, { mode: 'direct' });
    const after = ssidGroups(await read(conn, ap)).find((x) => x.ssid === 'RouteLink-5G')!;
    expect(after.issues).toEqual([]);
    expect(after.members.map((m) => m.network.mobilityDomain)).toEqual(['a1b2', 'a1b2']);
  });
});
