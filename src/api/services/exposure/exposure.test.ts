import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FixtureConnection, ok } from '../../../../test/fixture-connection';
import type { UciSection } from '../../uci';
import { parseFirewall } from '../firewall';
import { configExposure, getExposure, mergeExposure, type ConfigItem, type ExposureEntry } from './index';

const RULESET = readFileSync(join(__dirname, '../../../../test/fixtures/handmade/nft-ruleset-fw4.json'), 'utf8');
const LEASE_FILE = '/var/run/miniupnpd.leases';
const LEASES = 'UDP:3074:192.0.2.30:3074:1800003600:Steam Deck\nTCP:9000:192.0.2.31:9000:0:Media:Server\n';

const sec = (name: string, type: string, index: number, values: Record<string, string | string[]>): UciSection => ({
  '.name': name,
  '.type': type,
  '.anonymous': true,
  '.index': index,
  ...values,
});
/** The settings the fixture's fw4 table was compiled from, plus Old-Camera, which the live ruleset lacks. */
const FIREWALL: Record<string, UciSection> = Object.fromEntries(
  [
    sec('lan', 'zone', 0, { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }),
    sec('wan', 'zone', 1, { name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', mtu_fix: '1' }),
    sec('r1', 'rule', 2, { name: 'Allow-DHCP-Renew', src: 'wan', proto: 'udp', dest_port: '68', target: 'ACCEPT', family: 'ipv4' }),
    sec('r2', 'rule', 3, { name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT' }),
    sec('r3', 'rule', 4, { name: 'Allow-DHCPv6', src: 'wan', proto: 'udp', dest_port: '546', family: 'ipv6', target: 'ACCEPT' }),
    sec('r4', 'rule', 5, { name: 'Allow-ISAKMP', src: 'wan', dest: 'lan', proto: 'udp', dest_port: '500', target: 'ACCEPT' }),
    sec('r5', 'rule', 6, { name: 'Allow-SSH-Office', src: 'wan', proto: 'tcp', dest_port: '22', src_ip: '198.51.100.0/24', target: 'ACCEPT' }),
    sec('r6', 'rule', 7, { name: 'Allow-Web-Any', src: '*', proto: 'tcp', dest_port: '8080', target: 'ACCEPT' }),
    sec('r7', 'rule', 8, { name: 'Old-FTP', src: 'wan', proto: 'tcp', dest_port: '21', target: 'ACCEPT', enabled: '0' }),
    sec('f1', 'redirect', 9, { name: 'NAS-HTTPS', src: 'wan', proto: 'tcp', src_dport: '8443', dest: 'lan', dest_ip: '192.0.2.20', dest_port: '443', target: 'DNAT' }),
    sec('f2', 'redirect', 10, { name: 'Game-Server', src: 'wan', src_dport: '27015', dest: 'lan', dest_ip: '192.0.2.30', target: 'DNAT' }),
    sec('f3', 'redirect', 11, { name: 'Old-Camera', src: 'wan', proto: 'tcp', src_dport: '8554', dest: 'lan', dest_ip: '192.0.2.40', dest_port: '554', target: 'DNAT' }),
  ].map((s) => [s['.name'], s]),
);
const upnpd = (enabled: string): Record<string, UciSection> => ({
  config: { '.name': 'config', '.type': 'upnpd', enabled, upnp_lease_file: LEASE_FILE },
});

function router(o: { upnp?: boolean; nft?: boolean } = {}) {
  const conn = new FixtureConnection('none')
    .override('uci.get.firewall', ok({ values: FIREWALL }))
    .override('uci.get.upnpd', ok({ values: upnpd(o.upnp === false ? '0' : '1') }))
    .override('file.read', ok({ data: LEASES }));
  if (o.nft !== false) conn.onCgiExec((argv) => (argv[0] === '/usr/sbin/nft' ? RULESET : ''));
  return conn;
}

const brief = (entries: ExposureEntry[]) =>
  entries.map(
    (e) =>
      `${e.state} ${e.origin} ${e.kind} ${e.proto} ${e.extPort}→${e.target}:${e.intPort}` +
      `${e.restricted ? ' restricted' : ''}${e.builtin ? ' builtin' : ''}`,
  );

describe('configExposure', () => {
  it('lists the enabled WAN port forwards and accepting rules, one per protocol, port and target', () => {
    const items = configExposure(parseFirewall(FIREWALL));
    expect(
      items.map((i) => `${i.kind} ${i.proto} ${i.extPort}→${i.target}:${i.intPort}${i.restricted ? ' restricted' : ''} [${i.section}]`),
    ).toEqual([
      'forward tcp 8443→192.0.2.20:443 [f1]',
      'forward tcp 27015→192.0.2.30:27015 [f2]',
      'forward udp 27015→192.0.2.30:27015 [f2]',
      'forward tcp 8554→192.0.2.40:554 [f3]',
      'rule udp 68→router:68 [r1]',
      'rule udp 546→router:546 [r3]',
      'rule udp 500→zone:lan:500 [r4]',
      'rule tcp 22→router:22 restricted [r5]',
      'rule tcp 8080→router:8080 [r6]',
    ]);
  });

  it('reads a forward without an outside port as every port (DMZ), and one without an address as to the router', () => {
    const items = configExposure(
      parseFirewall({
        wan: FIREWALL.wan,
        dmz: sec('dmz', 'redirect', 1, { name: 'DMZ', src: 'wan', dest: 'lan', dest_ip: '192.0.2.60', target: 'DNAT' }),
        web: sec('web', 'redirect', 2, { name: 'Web-UI', src: 'wan', proto: 'tcp', src_dport: '8081', dest_port: '80', target: 'DNAT' }),
        bad: sec('bad', 'redirect', 3, { name: 'Bad', src: 'wan', proto: 'tcp', src_dport: 'http', dest_ip: '192.0.2.61', target: 'DNAT' }),
      }),
    );
    expect(items.map((i) => `${i.kind} ${i.proto} ${i.extPort}→${i.target}:${i.intPort} [${i.section}]`)).toEqual([
      'forward tcp 1-65535→192.0.2.60:1-65535 [dmz]',
      'forward udp 1-65535→192.0.2.60:1-65535 [dmz]',
      'forward tcp 8081→router:80 [web]',
    ]);
  });
});

describe('mergeExposure', () => {
  const item = (section: string, restricted: boolean): ConfigItem => ({
    kind: 'rule',
    proto: 'tcp',
    extPort: '443',
    target: 'router',
    intPort: '443',
    restricted,
    section,
  });

  it('counts a port as open when one of two settings that open it is unrestricted', () => {
    const [e] = mergeExposure([item('limited', true), item('open', false)], [], []);
    expect(e).toMatchObject({ restricted: false, section: 'limited', state: 'config-only' });
    expect(mergeExposure([item('a', true), item('b', true)], [], null)[0]).toMatchObject({ restricted: true, state: 'unchecked' });
  });

  it('attaches a lease to the live UPnP rule it names, and lists a rule nothing names as not in settings', () => {
    const lease = { ref: { via: 'luci' as const, token: 1, revocable: true }, proto: 'udp' as const, extPort: 3074, ip: '192.0.2.30', intPort: 3074, description: 'Console' };
    const live = (extPort: string, target: string) => ({
      kind: 'upnp' as const,
      proto: 'udp' as const,
      extPort,
      target,
      intPort: extPort,
      restricted: false,
      origin: 'upnp' as const,
    });
    const entries = mergeExposure([], [lease], [live('3074', '192.0.2.30'), live('3075', '192.0.2.31')]);
    expect(entries.map((e) => `${e.state} ${e.extPort} ${e.lease ? 'lease' : '-'} ${e.name ?? ''}`)).toEqual([
      'kernel-only 3075 - ',
      'consistent 3074 lease Console',
    ]);
  });
});

describe('DMZ and redirect-to-router forwards against fw4', () => {
  const fw = parseFirewall({
    wan: FIREWALL.wan,
    dmz: sec('dmz', 'redirect', 1, { name: 'DMZ', src: 'wan', dest: 'lan', dest_ip: '192.0.2.60', target: 'DNAT' }),
    web: sec('web', 'redirect', 2, { name: 'Web-UI', src: 'wan', proto: 'tcp', src_dport: '8081', dest_port: '80', target: 'DNAT' }),
    ssh: sec('ssh', 'redirect', 3, { name: 'SSH-Alt', src: 'wan', proto: 'tcp', src_dport: '2200', target: 'DNAT' }),
  });
  /** What fw4 compiles them to: no port match for the DMZ, `redirect` where there is no address. */
  const ruleset = {
    nftables: [
      { table: { family: 'inet', name: 'fw4', handle: 1 } },
      ...[
        [
          { match: { op: '==', left: { meta: { key: 'nfproto' } }, right: 'ipv4' } },
          { match: { op: '==', left: { meta: { key: 'l4proto' } }, right: { set: ['tcp', 'udp'] } } },
          { dnat: { family: 'ip', addr: '192.0.2.60' } },
        ],
        [
          { match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: 8081 } },
          { redirect: { port: 80 } },
        ],
        [{ match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: 2200 } }, { redirect: null }],
      ].map((expr, i) => ({ rule: { family: 'inet', table: 'fw4', chain: 'dstnat_wan', handle: 10 + i, expr } })),
    ],
  };

  it('lines both sides up', async () => {
    const conn = new FixtureConnection('none').onCgiExec(() => JSON.stringify(ruleset));
    const e = await getExposure(conn, { firewall: fw, upnpd: null });
    expect(brief(e.entries)).toEqual([
      'consistent firewall forward tcp 1-65535→192.0.2.60:1-65535',
      'consistent firewall forward udp 1-65535→192.0.2.60:1-65535',
      'consistent firewall forward tcp 2200→router:2200',
      'consistent firewall forward tcp 8081→router:80',
    ]);
  });
});

describe('getExposure', () => {
  it('lines the settings and leases up with the live ruleset, worst first', async () => {
    const conn = router();
    const e = await getExposure(conn);
    expect(e).toMatchObject({ kernelChecked: true, upnpEnabled: true });
    expect(brief(e.entries)).toEqual([
      'kernel-only other forward tcp 51413→192.0.2.20:51413',
      'kernel-only upnp upnp tcp 6881→192.0.2.50:6881',
      'kernel-only firewall rule tcp 2222→router:2222',
      'config-only firewall forward tcp 8554→192.0.2.40:554',
      'config-only upnp upnp tcp 9000→192.0.2.31:9000',
      'consistent firewall forward tcp 8443→192.0.2.20:443',
      'consistent firewall forward tcp 27015→192.0.2.30:27015',
      'consistent firewall forward udp 27015→192.0.2.30:27015',
      'consistent upnp upnp udp 3074→192.0.2.30:3074',
      'consistent firewall rule tcp 22→router:22 restricted',
      'consistent firewall rule udp 68→router:68 builtin',
      'consistent firewall rule udp 500→zone:lan:500 builtin',
      'consistent firewall rule udp 546→router:546 builtin',
      'consistent firewall rule tcp 8080→router:8080',
    ]);
    expect(e.entries.find((x) => x.extPort === '8443')).toMatchObject({ name: 'NAS-HTTPS', section: 'f1' });
    expect(e.entries.find((x) => x.extPort === '3074')).toMatchObject({
      name: 'Steam Deck',
      lease: { ref: { via: 'file', file: LEASE_FILE, line: 1 } },
    });
    expect(conn.execs).toEqual([['/usr/sbin/nft', '--terse', '--json', 'list', 'ruleset']]);
  });

  describe('UPnP through luci-app-upnp', () => {
    const steam = { num: '1', proto: 'UDP', extport: 3074, intaddr: '192.0.2.30', intport: 3074, descr: 'Steam Deck', expires: 600 };
    const torrent = { num: '2', proto: 'TCP', extport: 6881, intaddr: '192.0.2.50', intport: 6881, descr: 'Torrent', expires: 900 };
    const withStatus = (rules: unknown[]) => router().override('luci.upnp.get_status', ok({ rules }));

    it('reads the mappings from get_status, each revocable when every rule has its lease line', async () => {
      const conn = withStatus([steam, torrent]);
      const e = await getExposure(conn);
      expect(brief(e.entries.filter((x) => x.kind === 'upnp'))).toEqual([
        'consistent upnp upnp udp 3074→192.0.2.30:3074',
        'consistent upnp upnp tcp 6881→192.0.2.50:6881',
      ]);
      expect(e.entries.find((x) => x.extPort === '6881')?.lease?.ref).toEqual({ via: 'luci', token: 2, revocable: true });
      expect(conn.calls.some((c) => c.object === 'file' && c.method === 'read')).toBe(false);
    });

    it('lists a rule without a lease line as not in settings, and then offers no revoke at all', async () => {
      // upnpd writes no lease file for it: luci-app-upnp lists it, but its num names no lease line.
      const { descr: _d, expires: _x, ...bare } = torrent;
      const e = await getExposure(withStatus([steam, bare]));
      expect(brief(e.entries.filter((x) => x.kind === 'upnp'))).toEqual([
        'kernel-only upnp upnp tcp 6881→192.0.2.50:6881',
        'consistent upnp upnp udp 3074→192.0.2.30:3074',
      ]);
      expect(e.entries.find((x) => x.extPort === '6881')?.lease).toBeUndefined();
      expect(e.entries.find((x) => x.extPort === '3074')?.lease?.ref).toEqual({ via: 'luci', token: 1, revocable: false });
    });
  });

  it("revokes nothing through LuCI when the live ruleset has a UPnP rule get_status doesn't list", async () => {
    // get_status's pattern skips rules with extra matches (a remote host), whose lease lines still count.
    const steam = { num: '1', proto: 'UDP', extport: 3074, intaddr: '192.0.2.30', intport: 3074, descr: 'Steam Deck', expires: 600 };
    const e = await getExposure(router().override('luci.upnp.get_status', ok({ rules: [steam] })));
    expect(brief(e.entries.filter((x) => x.kind === 'upnp'))).toEqual([
      'kernel-only upnp upnp tcp 6881→192.0.2.50:6881',
      'consistent upnp upnp udp 3074→192.0.2.30:3074',
    ]);
    expect(e.entries.find((x) => x.extPort === '3074')?.lease?.ref).toEqual({ via: 'luci', token: 1, revocable: false });
  });

  it('only lists the settings when nft cannot be run (fw3, or no permission)', async () => {
    const e = await getExposure(router({ nft: false }));
    expect(e.kernelChecked).toBe(false);
    expect(e.entries).toHaveLength(11);
    expect(new Set(e.entries.map((x) => x.state))).toEqual(new Set(['unchecked']));
  });

  it('runs nft through file exec where there is no cgi-exec', async () => {
    const conn = router({ nft: false }).override('file.exec', ok({ code: 0, stdout: RULESET }));
    (conn as { cgiExec?: unknown }).cgiExec = undefined;
    const e = await getExposure(conn);
    expect(e.kernelChecked).toBe(true);
    expect(conn.calls.find((c) => c.object === 'file' && c.method === 'exec')?.params).toEqual({
      command: '/usr/sbin/nft',
      params: ['--terse', '--json', 'list', 'ruleset'],
    });
  });

  it('does not read leases while UPnP is off', async () => {
    const conn = router({ upnp: false });
    const e = await getExposure(conn);
    expect(e.upnpEnabled).toBe(false);
    expect(conn.calls.some((c) => c.object === 'file' && c.method === 'read')).toBe(false);
    expect(e.entries.filter((x) => x.lease)).toEqual([]);
  });

  it('reuses settings the caller already read', async () => {
    const conn = router();
    await getExposure(conn, { firewall: parseFirewall(FIREWALL), upnpd: Object.values(upnpd('1')) });
    expect(conn.calls.some((c) => c.object === 'uci')).toBe(false);
  });
});
