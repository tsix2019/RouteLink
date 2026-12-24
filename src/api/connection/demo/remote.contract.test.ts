/**
 * Contract: the remote-access services (Tailscale, ZeroTier) against the demo router, so demo mode can show
 * the remote-access screen.
 */
import { detectCapabilities } from '../../capabilities';
import {
  getTailscale,
  getZerotier,
  joinZerotier,
  leaveZerotier,
  setTailscaleLan,
  setTailscaleRoutes,
  setTailscaleAutostart,
  setTailscaleRunning,
  setZerotierEnabled,
  tailscaleConnect,
} from '../../services/remote';
import { DemoConnection } from './connection';

const demo = () => new DemoConnection(2026, () => Date.UTC(2026, 11, 24, 1), 0);

describe('remote access on the demo router', () => {
  it('has both packages', async () => {
    const caps = await detectCapabilities(demo());
    expect(caps['remote.tailscale']).toEqual({ status: 'ok' });
    expect(caps['remote.zerotier']).toEqual({ status: 'ok' });
  });

  it('Tailscale: status, peers, LAN route and exit node', async () => {
    const conn = demo();
    const ts = await getTailscale(conn);
    expect(ts).toMatchObject({
      state: 'running',
      running: true,
      autostart: true,
      version: '1.76.6',
      hostName: 'openwrt',
      dnsName: 'openwrt.demo-family.ts.net',
      ips: ['100.101.7.12', 'fd7a:115c:a1e0::4a01:70c'],
      advertiseRoutes: [],
      advertiseExitNode: false,
    });
    expect(ts.peers.map((p) => [p.name, p.online])).toEqual([
      ['alex-iphone', true],
      ['alex-macbook', true],
      ['vps-tokyo', true],
      ['mum-ipad', false],
      ['nas', false],
    ]);
    expect(ts.peers[3].lastSeen).toBe('2026-12-20T19:42:10Z');

    await setTailscaleLan(conn, ts, true);
    let next = await getTailscale(conn);
    expect(next.advertiseRoutes).toHaveLength(1);
    expect(next.advertiseRoutes![0]).toMatch(/^\d+\.\d+\.\d+\.0\/24$/);

    await setTailscaleRoutes(conn, next.advertiseRoutes!, true);
    next = await getTailscale(conn);
    expect(next.advertiseExitNode).toBe(true);

    await setTailscaleLan(conn, next, false);
    next = await getTailscale(conn);
    expect(next).toMatchObject({ advertiseRoutes: [], advertiseExitNode: true });
  });

  it('Tailscale: login URL while logged out, daemon stop and start', async () => {
    const conn = demo();
    conn.state.remote.tailscale.backend = 'NeedsLogin';
    const ts = await getTailscale(conn);
    expect(ts.state).toBe('needs-login');
    expect(ts.authUrl).toBe('https://login.tailscale.com/a/1d2e3f4a5b6c');
    expect(await tailscaleConnect(conn, ts)).toBe('https://login.tailscale.com/a/1d2e3f4a5b6c');

    await setTailscaleRunning(conn, false);
    expect(await getTailscale(conn)).toMatchObject({ state: 'daemon-stopped', running: false, autostart: true });
    await setTailscaleAutostart(conn, false);
    await setTailscaleRunning(conn, true);
    expect(await getTailscale(conn)).toMatchObject({ state: 'needs-login', running: true, autostart: false });
  });

  it('ZeroTier: node, networks, join and leave, switch', async () => {
    const conn = demo();
    const zt = await getZerotier(conn);
    expect(zt).toMatchObject({ enabled: true, running: true, nodeId: 'c3f2a9e018', online: true });
    expect(zt.networks.map((n) => [n.id, n.name, n.status, n.configured])).toEqual([
      ['8bd5124fd6a1c2e3', 'home-lab', 'ok', true],
      ['a09acf02330ccc61', 'office', 'access-denied', true],
    ]);
    expect(zt.networks[0].addresses[0]).toBe('10.147.20.1/24');

    await joinZerotier(conn, '1C33C1CED015AB12');
    let next = await getZerotier(conn);
    expect(next.networks.find((n) => n.id === '1c33c1ced015ab12')).toMatchObject({
      status: 'requesting',
      configured: true,
    });

    await leaveZerotier(conn, 'a09acf02330ccc61');
    next = await getZerotier(conn);
    expect(next.networks.map((n) => n.id)).toEqual(['8bd5124fd6a1c2e3', '1c33c1ced015ab12']);

    await expect(joinZerotier(conn, '1234; reboot')).rejects.toMatchObject({ code: 'remote-network-id' });

    await setZerotierEnabled(conn, false);
    next = await getZerotier(conn);
    expect(next).toMatchObject({ enabled: false, running: false });
    expect(next.networks.every((n) => n.status === 'pending')).toBe(true);

    await setZerotierEnabled(conn, true);
    next = await getZerotier(conn);
    expect(next.networks.map((n) => [n.id, n.status])).toEqual([
      ['8bd5124fd6a1c2e3', 'ok'],
      ['1c33c1ced015ab12', 'requesting'],
    ]);
  });
});
