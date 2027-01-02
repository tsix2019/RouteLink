/**
 * Contract: the proxy plugin services against the demo router (OpenClash running, SSR Plus off, Passwall
 * running), so demo mode can show the proxy screens.
 */
import { detectCapabilities } from '../../capabilities';
import { detectedPlugins, PROXY_SERVICES } from '../../services/proxy';
import { DemoConnection } from './connection';

const demo = () => new DemoConnection(2026, () => Date.UTC(2026, 11, 23, 1), 0);

describe('proxy plugins on the demo router', () => {
  it('OpenClash: the core\u2019s connections of a host', async () => {
    const list = await PROXY_SERVICES.openclash.connectionsFor!(demo(), 'github.com');
    expect(list).toEqual([
      expect.objectContaining({ host: 'github.com', chains: ['HK 01', 'Auto', 'Proxy'], rule: 'DomainSuffix' }),
    ]);
  });

  it('detects all three plugins', async () => {
    expect(detectedPlugins(await detectCapabilities(demo()))).toEqual(['openclash', 'ssrplus', 'passwall']);
  });

  it('OpenClash: status, groups, node choice, latency and mode through the controller', async () => {
    const conn = demo();
    const oc = PROXY_SERVICES.openclash;
    expect(await oc.getStatus(conn)).toEqual({
      plugin: 'openclash',
      enabled: true,
      running: true,
      modes: ['rule', 'global', 'direct'],
      mode: 'rule',
      config: 'Demo-Airport.yaml',
      operationMode: 'fake-ip',
      node: 'Auto',
    });
    const { groups } = await oc.listNodes(conn);
    expect(groups.map((g) => g.name)).toEqual(['Proxy', 'Auto', 'Streaming', 'Final']);

    await oc.selectNode(conn, 'JP 01', 'Proxy');
    expect((await oc.getStatus(conn)).node).toBe('JP 01');
    await expect(oc.selectNode(conn, 'JP 01', 'Auto')).rejects.toThrow('HTTP 400');

    const delays = await oc.testLatency!(conn, 'Auto');
    expect(delays['HK 01']).toBeGreaterThan(30);
    expect(delays['TW 01']).toBeNull();
    const auto = (await oc.listNodes(conn)).groups.find((g) => g.name === 'Auto')!;
    expect(auto.nodes.find((n) => n.id === 'HK 01')?.delayMs).toBeGreaterThan(30);

    await oc.setMode(conn, 'global');
    expect(conn.state.uci.openclash.config.proxy_mode).toBe('global');
    expect(conn.state.proxy.clash.mode).toBe('global');
    expect((await oc.listNodes(conn)).groups[0].name).toBe('GLOBAL');

    expect(await oc.listConfigs!(conn)).toEqual(['Backup.yaml', 'Demo-Airport.yaml']);
    await oc.selectConfig!(conn, 'Backup.yaml');
    expect((await oc.getStatus(conn)).config).toBe('Backup.yaml');
  });

  it('OpenClash: off stops the core and its controller', async () => {
    const conn = demo();
    const oc = PROXY_SERVICES.openclash;
    await oc.setEnabled(conn, false);
    expect(await oc.getStatus(conn)).toMatchObject({ enabled: false, running: false });
    expect(await oc.listNodes(conn)).toEqual({ groups: [], unavailable: true });
    expect((await oc.getLog(conn)).pop()).toMatch(/openclash stopped$/);
    await oc.setEnabled(conn, true);
    expect(await oc.getStatus(conn)).toMatchObject({ enabled: true, running: true });
  });

  it('SSR Plus: switching on takes the first node and starts it', async () => {
    const conn = demo();
    const ssr = PROXY_SERVICES.ssrplus;
    expect(await ssr.getStatus(conn)).toMatchObject({ enabled: false, running: false, mode: 'router' });
    await ssr.setEnabled(conn, true);
    expect(await ssr.getStatus(conn)).toMatchObject({ enabled: true, running: true, node: 'HK-Demo-01' });
    await ssr.selectNode(conn, 'cfg_srv3');
    expect((await ssr.getStatus(conn)).node).toBe('us.example.net:443');
    await ssr.setMode(conn, 'gfw');
    expect((await ssr.getStatus(conn)).mode).toBe('gfw');
    await ssr.updateSubscription(conn);
    expect((await ssr.getLog(conn, 1))[0]).toMatch(/订阅更新成功/);
  });

  it('Passwall: node, preset mode and subscription', async () => {
    const conn = demo();
    const pw = PROXY_SERVICES.passwall;
    expect(await pw.getStatus(conn)).toMatchObject({ enabled: true, running: true, node: 'JP-Osaka', mode: 'chn_whitelist' });
    await pw.selectNode(conn, 'nodeSG');
    await pw.setMode(conn, 'gfw');
    const g = conn.state.uci.passwall.cfg_global;
    expect(g).toMatchObject({ node: 'nodeSG', proxy_mode_preset: 'gfw', tcp_proxy_mode: 'disable', chn_list: '0' });
    expect(g.use_direct_list).toBeUndefined();
    await pw.updateSubscription(conn);
    expect((await pw.getLog(conn)).pop()).toMatch(/订阅完毕/);
  });

  it('never hands out node secrets', async () => {
    const conn = demo();
    for (const service of Object.values(PROXY_SERVICES)) {
      const json = JSON.stringify(await service.listNodes(conn));
      expect(json).not.toMatch(/demo-ss-password|demo-trojan|demo-passwall|0000-4000|1111-4111|2222-4222|dashboard-secret/);
    }
  });
});
