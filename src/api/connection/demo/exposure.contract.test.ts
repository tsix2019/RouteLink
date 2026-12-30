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
      lease: { file: '/var/run/miniupnpd.leases', line: 1 },
    });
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

  it('lists no UPnP mappings once UPnP is off', async () => {
    const conn = demo();
    await stageAndApply(conn, [uci.set('upnpd', 'config', { enabled: '0' })], { mode: 'direct' });
    await serviceAction(conn, 'miniupnpd', 'stop');
    const e = await getExposure(conn);
    expect(e.upnpEnabled).toBe(false);
    expect(e.entries.some((x) => x.kind === 'upnp')).toBe(false);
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
