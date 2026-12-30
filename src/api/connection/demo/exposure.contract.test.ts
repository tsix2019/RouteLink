/**
 * Contract for the security checkup's exposure list (homelab B): the demo router must answer every call
 * getExposure and revokeUpnp make, and its live ruleset must follow its firewall settings.
 */
import { getExposure, revokeUpnp, type ExposureEntry } from '../../services/exposure';
import { serviceAction } from '../../services/services';
import { stageAndApply, uci } from '../../uci';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const demo = () => new DemoConnection(2026, () => NOW, 0);
const brief = (entries: ExposureEntry[]) =>
  entries.filter((e) => !e.builtin).map((e) => `${e.state} ${e.origin} ${e.kind} ${e.proto} ${e.extPort}`);

describe('demo router: exposure', () => {
  it('has a port forward, a UPnP mapping and a DNAT rule another program added', async () => {
    const e = await getExposure(demo());
    expect(e).toMatchObject({ kernelChecked: true, upnpEnabled: true });
    expect(brief(e.entries)).toEqual([
      'kernel-only other forward tcp 51413',
      'consistent firewall forward tcp 8443',
      'consistent firewall forward udp 8443',
      'consistent upnp upnp udp 3074',
      'consistent firewall rule udp 51820',
    ]);
    // Allow-DHCP-Renew
    expect(e.entries.filter((x) => x.builtin)).toHaveLength(1);
    expect(e.entries.find((x) => x.origin === 'upnp')).toMatchObject({
      name: 'Switch Online',
      lease: { ref: { via: 'luci', token: 1, revocable: true } },
    });
    // get_status counts seconds left; the app puts them on the phone's clock.
    const left = e.entries.find((x) => x.origin === 'upnp')!.lease!.expiresAt! - Date.now() / 1000;
    expect(Math.abs(left - 3 * 3600)).toBeLessThan(60);
  });

  it("answers luci-app-upnp's get_status like its ucode: rule number, lease details, remaining seconds", async () => {
    const conn = demo();
    await expect(conn.call('luci.upnp', 'get_status', {})).resolves.toEqual({
      rules: [
        {
          num: '1',
          proto: 'UDP',
          extport: 3074,
          intaddr: expect.stringMatching(/^192\.168\./),
          intport: 3074,
          descr: 'Switch Online',
          expires: 3 * 3600,
        },
      ],
    });
    await expect(conn.call('luci.upnp', 'delete_rule', { token: '1' })).resolves.toEqual({ result: 'OK' });
    await expect(conn.call('luci.upnp', 'get_status', {})).resolves.toEqual({ rules: [] });
    await expect(conn.call('luci.upnp', 'delete_rule', { token: '0' })).resolves.toEqual({ result: 'Bad request' });
  });

  it('revokes the UPnP mapping through luci-app-upnp', async () => {
    const conn = demo();
    const upnp = (await getExposure(conn)).entries.find((x) => x.origin === 'upnp')!;
    await revokeUpnp(conn, upnp.lease!);
    expect((await getExposure(conn)).entries.some((x) => x.origin === 'upnp')).toBe(false);
  });

  it('follows firewall edits: a new port forward is live at once', async () => {
    const conn = demo();
    await stageAndApply(
      conn,
      [
        uci.add('firewall', 'redirect', {
          name: 'Camera',
          src: 'wan',
          proto: 'tcp',
          src_dport: '8554',
          dest: 'lan',
          dest_ip: '192.0.2.109',
          dest_port: '554',
          target: 'DNAT',
        }),
      ],
      { mode: 'direct' },
    );
    expect((await getExposure(conn)).entries.find((x) => x.name === 'Camera')).toMatchObject({
      state: 'consistent',
      section: expect.any(String),
    });
  });

  it('compiles a DMZ forward and a forward to the router the way fw4 does, so both line up', async () => {
    const conn = demo();
    await stageAndApply(
      conn,
      [
        uci.add('firewall', 'redirect', { name: 'DMZ', src: 'wan', dest: 'lan', dest_ip: '192.0.2.60', target: 'DNAT' }),
        uci.add('firewall', 'redirect', { name: 'Web-UI', src: 'wan', proto: 'tcp', src_dport: '8081', dest_port: '80', target: 'DNAT' }),
      ],
      { mode: 'direct' },
    );
    const e = await getExposure(conn);
    expect(brief(e.entries.filter((x) => x.name === 'DMZ' || x.name === 'Web-UI'))).toEqual([
      'consistent firewall forward tcp 1-65535',
      'consistent firewall forward udp 1-65535',
      'consistent firewall forward tcp 8081',
    ]);
    expect(e.entries.find((x) => x.name === 'Web-UI')).toMatchObject({ target: 'router', intPort: '80' });
  });

  it('lists no UPnP mappings once UPnP is off', async () => {
    const conn = demo();
    await stageAndApply(conn, [uci.set('upnpd', 'config', { enabled: '0' })], { mode: 'direct' });
    await serviceAction(conn, 'miniupnpd', 'stop');
    const e = await getExposure(conn);
    expect(e.upnpEnabled).toBe(false);
    expect(e.entries.some((x) => x.kind === 'upnp')).toBe(false);
    // miniupnpd's chain is gone with it.
    await expect(conn.call('luci.upnp', 'get_status', {})).resolves.toEqual({ rules: [] });
  });

  it("writes miniupnpd's rules where and as miniupnpd does: hooked into fw4's dstnat chain, raw protocol byte", async () => {
    const out = JSON.parse(await demo().cgiExec(['/usr/sbin/nft', '--terse', '--json', 'list', 'ruleset'])) as {
      nftables: { rule?: { chain: string; expr: Record<string, unknown>[] } }[];
    };
    const rules = out.nftables.flatMap((o) => (o.rule ? [o.rule] : []));
    const jumps = (to: string) => rules.filter((r) => JSON.stringify(r.expr) === JSON.stringify([{ jump: { target: to } }]));
    expect(jumps('upnp_prerouting').map((r) => r.chain)).toEqual(['dstnat']);
    expect(jumps('upnp_forward').map((r) => r.chain)).toEqual(['forward']);
    expect(rules.find((r) => r.chain === 'upnp_prerouting')?.expr).toEqual([
      { match: { op: '==', left: { meta: { key: 'iif' } }, right: 'pppoe-wan' } },
      { match: { op: '==', left: { payload: { base: 'nh', offset: 72, len: 8 } }, right: 17 } },
      { match: { op: '==', left: { payload: { protocol: 'th', field: 'dport' } }, right: 3074 } },
      { counter: { packets: 0, bytes: 0 } },
      { dnat: { family: 'ip', addr: expect.any(String), port: 3074 } },
    ]);
  });

  it('runs nft only with the exact command line LuCI grants (rpcd matches all of it)', async () => {
    await expect(demo().cgiExec(['/usr/sbin/nft', '--terse', '--json', 'list', 'ruleset'])).resolves.toMatch(/^\{"nftables":/);
    await expect(demo().cgiExec(['/usr/sbin/nft', '-j', '-t', 'list', 'ruleset'])).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
  });

  it('serves files through cgi-download like file read', async () => {
    await expect(demo().cgiRead('/var/run/miniupnpd.leases')).resolves.toMatch(/^UDP:3074:[\d.]+:3074:\d+:Switch Online\n$/);
    await expect(demo().cgiRead('/etc/shadow')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
