import type { RouterConnection } from '../../connection/types';
import { UbusError } from '../../ubus/errors';
import { callKey, type UbusCall, type UbusResult } from '../../ubus/types';
import type { UciSection } from '../../uci';
import {
  controllerArgs,
  controllerOf,
  currentNode,
  openclash,
  parseClashConnections,
  parseCurl,
  parseProxies,
} from './openclash';
import { modeScheme, parsePasswallNodes, parsePasswallStatus, passwall, passwallModeChanges } from './passwall';
import { parseSsrNodes, parseSsrStatus, ssrplus } from './ssrplus';
import { runDetached, tailLog } from './types';

const sec = (name: string, type: string, values: Record<string, string | string[]> = {}) =>
  ({ '.name': name, '.type': type, ...values }) as UciSection;

/** Records every call; answers from `handlers` by call key ("uci.get"), else METHOD_NOT_FOUND. */
class MockConnection implements RouterConnection {
  readonly kind = 'live' as const;
  readonly routerId = 'mock';
  readonly calls: UbusCall[] = [];
  constructor(private readonly handlers: Record<string, (params: Record<string, unknown>) => unknown>) {}
  async call<T>(object: string, method: string, params?: Record<string, unknown>): Promise<T> {
    const [r] = await this.batch([{ object, method, params }]);
    if (!r.ok) throw r.error;
    return r.data as T;
  }
  async batch(calls: UbusCall[]): Promise<UbusResult[]> {
    return calls.map((c) => {
      this.calls.push(c);
      const h = this.handlers[callKey(c)];
      if (!h) return { ok: false, error: new UbusError('METHOD_NOT_FOUND', callKey(c)) };
      try {
        return { ok: true, data: h(c.params ?? {}) };
      } catch (error) {
        return { ok: false, error: error as UbusError };
      }
    });
  }
  async ping() {
    return true;
  }
  /** The commands run through `file exec`, as "command arg arg". */
  execs() {
    return this.calls
      .filter((c) => callKey(c) === 'file.exec')
      .map((c) => [c.params!.command, ...((c.params!.params as string[]) ?? [])].join(' '));
  }
}

const SSR: Record<string, UciSection> = {
  cfg01: sec('cfg01', 'global', { global_server: 'srv2', run_mode: 'gfw' }),
  srv1: sec('srv1', 'servers', { alias: 'HK', type: 'ss', server: 'hk.example.net', server_port: '8388', password: 'p@ss' }),
  srv2: sec('srv2', 'servers', {
    type: 'v2ray',
    v2ray_protocol: 'vless',
    server: '198.51.100.7',
    server_port: '443',
    vmess_id: 'uuid-secret',
  }),
};

describe('SSR Plus', () => {
  it('lists nodes without secrets, named by alias or host', () => {
    const nodes = parseSsrNodes(SSR);
    expect(nodes).toEqual([
      { id: 'srv1', name: 'HK', type: 'ss', host: 'hk.example.net', port: 8388 },
      { id: 'srv2', name: '198.51.100.7:443', type: 'vless', host: '198.51.100.7', port: 443 },
    ]);
    expect(JSON.stringify(nodes)).not.toMatch(/p@ss|uuid-secret/);
  });

  it('reads the main server, the mode and the running state', () => {
    expect(parseSsrStatus(SSR, ['/usr/bin/xray -config /var/etc/ssrplus/tcp-only-ssr-retcp.json'])).toEqual({
      plugin: 'ssrplus',
      enabled: true,
      running: true,
      modes: ['gfw', 'router', 'all'],
      mode: 'gfw',
      node: '198.51.100.7:443',
    });
    const off = { ...SSR, cfg01: sec('cfg01', 'global', { global_server: 'nil', run_mode: 'oversea' }) };
    expect(parseSsrStatus(off, [])).toMatchObject({ enabled: false, running: false, mode: 'router' });
    expect(parseSsrStatus(off).running).toBeUndefined();
    expect(parseSsrStatus(off).node).toBeUndefined();
  });

  it('switches the node on the anonymous global section, then restarts detached', async () => {
    const conn = new MockConnection({
      'uci.get': () => ({ values: SSR }),
      'uci.set': () => ({}),
      'uci.apply': () => ({}),
      'file.exec': () => ({ code: 0 }),
    });
    await ssrplus.selectNode(conn, 'srv1');
    const set = conn.calls.find((c) => callKey(c) === 'uci.set');
    expect(set?.params).toEqual({ config: 'shadowsocksr', section: 'cfg01', values: { global_server: 'srv1' } });
    expect(conn.calls.find((c) => callKey(c) === 'uci.apply')?.params).toEqual({ rollback: false });
    expect(conn.execs()).toEqual(['/bin/sh -c /etc/init.d/shadowsocksr restart >/dev/null 2>&1 </dev/null &']);
    await expect(ssrplus.selectNode(conn, 'cfg01')).rejects.toThrow('unknown node');
  });

  it('switching on picks the first node; subscriptions log where LuCI logs them', async () => {
    const values = { ...SSR, cfg01: sec('cfg01', 'global', { global_server: 'nil' }) };
    const conn = new MockConnection({
      'uci.get': () => ({ values }),
      'uci.set': () => ({}),
      'uci.apply': () => ({}),
      'file.exec': () => ({ code: 0 }),
    });
    await ssrplus.setEnabled(conn, true);
    expect(conn.calls.find((c) => callKey(c) === 'uci.set')?.params).toMatchObject({ values: { global_server: 'srv1' } });
    await ssrplus.updateSubscription(conn);
    expect(conn.execs().pop()).toBe(
      '/bin/sh -c /usr/bin/lua /usr/share/shadowsocksr/subscribe.lua >>/var/log/ssrplus.log 2>&1 </dev/null &',
    );
    await expect(ssrplus.setMode(conn, 'oversea')).rejects.toThrow();
  });
});

const PW: Record<string, UciSection> = {
  g: sec('g', 'global', {
    enabled: '1',
    node: 'n2',
    proxy_mode_preset: 'chn_whitelist',
    use_direct_list: '1',
    use_gfw_list: '1',
  }),
  n1: sec('n1', 'nodes', { remarks: 'HK', type: 'Xray', protocol: 'vmess', address: 'hk.example.org', port: '443', uuid: 'x' }),
  n2: sec('n2', 'nodes', { type: 'SS-Rust', address: '203.0.113.9', port: '8388', password: 'y' }),
};

describe('Passwall', () => {
  it('lists nodes and reads the preset mode', () => {
    expect(parsePasswallNodes(PW)).toEqual([
      { id: 'n1', name: 'HK', type: 'Xray vmess', host: 'hk.example.org', port: 443 },
      { id: 'n2', name: '203.0.113.9:8388', type: 'SS-Rust', host: '203.0.113.9', port: 8388 },
    ]);
    expect(parsePasswallStatus(PW, ['/tmp/etc/passwall/bin/xray run -c /tmp/etc/passwall/acl/default/global.json'])).toEqual({
      plugin: 'passwall',
      enabled: true,
      running: true,
      modes: ['gfw', 'chn_whitelist', 'return_chn', 'global'],
      mode: 'chn_whitelist',
      node: '203.0.113.9:8388',
    });
  });

  it('reads releases before the preset rework (tcp_node, the mode in tcp_proxy_mode)', () => {
    const old = { ...PW, g: sec('g', 'global', { enabled: '0', tcp_node: 'n1', tcp_proxy_mode: 'chnroute' }) };
    expect(modeScheme(old.g)).toBe('legacy');
    expect(parsePasswallStatus(old, [])).toMatchObject({ enabled: false, mode: 'chnroute', node: 'HK' });
    expect(passwallModeChanges(old.g, 'global')).toEqual([
      { object: 'uci', method: 'set', params: { config: 'passwall', section: 'g', values: { tcp_proxy_mode: 'global', udp_proxy_mode: 'global' } } },
    ]);
    // A custom combination (proxy / disable) has no single mode to switch.
    const custom = sec('g', 'global', { tcp_proxy_mode: 'proxy' });
    expect(parsePasswallStatus({ g: custom }).modes).toEqual([]);
    expect(() => passwallModeChanges(custom, 'global')).toThrow();
  });

  it('expands a preset as LuCI does, deleting only options that exist', () => {
    expect(passwallModeChanges(PW.g, 'gfw')).toEqual([
      { object: 'uci', method: 'delete', params: { config: 'passwall', section: 'g', option: 'use_direct_list' } },
      { object: 'uci', method: 'delete', params: { config: 'passwall', section: 'g', option: 'use_gfw_list' } },
      {
        object: 'uci',
        method: 'set',
        params: {
          config: 'passwall',
          section: 'g',
          values: { proxy_mode_preset: 'gfw', chn_list: '0', tcp_proxy_mode: 'disable', udp_proxy_mode: 'disable' },
        },
      },
    ]);
    // global sets use_gfw_list itself, so it stays.
    expect(passwallModeChanges(PW.g, 'global').map((c) => c.params?.option ?? c.method)).toEqual(['use_direct_list', 'set']);
  });

  it('writes the node option of the release and restarts when enabled', async () => {
    const conn = new MockConnection({
      'uci.get': () => ({ values: PW }),
      'uci.set': () => ({}),
      'uci.apply': () => ({}),
      'file.exec': () => ({ code: 0 }),
    });
    await passwall.selectNode(conn, 'n1');
    expect(conn.calls.find((c) => callKey(c) === 'uci.set')?.params).toEqual({
      config: 'passwall',
      section: 'g',
      values: { node: 'n1' },
    });
    expect(conn.execs()).toEqual(['/bin/sh -c /etc/init.d/passwall restart >/dev/null 2>&1 </dev/null &']);
  });
});

const PROXIES = {
  proxies: {
    GLOBAL: { type: 'Selector', now: 'Proxy', all: ['Proxy', 'Auto', 'HK', 'JP', 'DIRECT'] },
    Proxy: { type: 'Selector', now: 'Auto', all: ['Auto', 'HK', 'JP'] },
    Auto: { type: 'URLTest', now: 'HK', all: ['HK', 'JP'] },
    HK: { type: 'Shadowsocks', history: [{ delay: 41 }] },
    JP: { type: 'Vmess', history: [{ delay: 0 }] },
    DIRECT: { type: 'Direct', history: [] },
  },
};

describe('OpenClash', () => {
  it('parses groups in config order with their nodes and last delays', () => {
    const groups = parseProxies(PROXIES, 'rule');
    expect(groups.map((g) => [g.name, g.type, g.selectable, g.now])).toEqual([
      ['Proxy', 'Selector', true, 'Auto'],
      ['Auto', 'URLTest', false, 'HK'],
    ]);
    expect(groups[0].nodes).toEqual([
      { id: 'Auto', name: 'Auto', type: 'URLTest' },
      { id: 'HK', name: 'HK', type: 'Shadowsocks', delayMs: 41 },
      { id: 'JP', name: 'JP', type: 'Vmess', delayMs: null },
    ]);
    expect(currentNode(groups)).toBe('Auto');
    expect(parseProxies(PROXIES, 'global')[0].name).toBe('GLOBAL');
    expect(parseProxies({})).toEqual([]);
  });

  it('builds controller requests for 127.0.0.1 with the secret', () => {
    const c = controllerOf(sec('config', 'openclash', { cn_port: '9091', dashboard_password: 's3cret' }));
    expect(c).toEqual({ port: 9091, secret: 's3cret' });
    expect(controllerOf(sec('config', 'openclash'))).toEqual({ port: 9090 });
    expect(controllerArgs(c, 'PUT', '/proxies/%E8%8A%82%E7%82%B9', { name: 'HK' })).toEqual([
      '-s',
      '-m',
      '8',
      '-X',
      'PUT',
      '-w',
      '\n%{http_code}',
      '-H',
      'Authorization: Bearer s3cret',
      '-H',
      'Content-Type: application/json',
      '-d',
      '{"name":"HK"}',
      'http://127.0.0.1:9091/proxies/%E8%8A%82%E7%82%B9',
    ]);
    expect(parseCurl('{"a":1}\n200')).toEqual({ status: 200, body: '{"a":1}' });
    expect(parseCurl('\n000')).toEqual({ status: 0, body: '' });
  });

  it('reports the controller as unavailable when curl cannot connect', async () => {
    const conn = new MockConnection({
      'uci.get': () => ({ values: { config: sec('config', 'openclash', { enable: '1' }) } }),
      'file.exec': () => ({ code: 7, stdout: '\n000' }),
    });
    expect(await openclash.listNodes(conn)).toEqual({ groups: [], unavailable: true });
  });

  it('only accepts config files from its config folder', async () => {
    const conn = new MockConnection({
      'uci.get': () => ({ values: { config: sec('config', 'openclash', { enable: '0' }) } }),
      'uci.set': () => ({}),
      'uci.apply': () => ({}),
    });
    await expect(openclash.selectConfig!(conn, '../../etc/passwd')).rejects.toThrow();
    await openclash.selectConfig!(conn, 'Home.yaml');
    expect(conn.calls.find((c) => callKey(c) === 'uci.set')?.params).toMatchObject({
      values: { config_path: '/etc/openclash/config/Home.yaml' },
    });
    expect(conn.execs()).toEqual([]);
  });

  const CONNECTIONS = {
    downloadTotal: 1,
    uploadTotal: 1,
    connections: [
      {
        id: 'a',
        metadata: { network: 'tcp', sourceIP: '192.168.8.102', destinationIP: '198.51.100.81', host: 'github.com' },
        upload: 100,
        download: 2000,
        chains: ['HK 01', 'Auto', 'Proxy'],
        rule: 'DomainSuffix',
        rulePayload: 'github.com',
      },
      {
        id: 'b',
        metadata: { network: 'tcp', sourceIP: '192.168.8.104', destinationIP: '198.51.100.82', host: 'API.github.com' },
        upload: 1,
        download: 2,
        chains: ['DIRECT'],
        rule: 'Match',
        rulePayload: '',
      },
      {
        id: 'c',
        metadata: { network: 'udp', sourceIP: '192.168.8.104', destinationIP: '198.51.100.83', host: 'notgithub.com' },
        chains: ['REJECT'],
      },
      { id: 'd', metadata: { sourceIP: '192.168.8.104', destinationIP: '198.51.100.84', host: '' }, chains: ['DIRECT'] },
    ],
  };

  it('picks the controller\u2019s connections of a host and its subdomains', () => {
    expect(parseClashConnections(CONNECTIONS, 'GitHub.com')).toEqual([
      {
        host: 'github.com',
        sourceIp: '192.168.8.102',
        destinationIp: '198.51.100.81',
        network: 'tcp',
        chains: ['HK 01', 'Auto', 'Proxy'],
        rule: 'DomainSuffix',
        rulePayload: 'github.com',
        upload: 100,
        download: 2000,
      },
      {
        host: 'api.github.com',
        sourceIp: '192.168.8.104',
        destinationIp: '198.51.100.82',
        network: 'tcp',
        chains: ['DIRECT'],
        rule: 'Match',
        upload: 1,
        download: 2,
      },
    ]);
    expect(parseClashConnections({}, 'github.com')).toEqual([]);
  });

  it('asks the controller for /connections', async () => {
    const conn = new MockConnection({
      'uci.get': () => ({ values: { config: sec('config', 'openclash', { enable: '1', cn_port: '9090' }) } }),
      'file.exec': () => ({ code: 0, stdout: `${JSON.stringify(CONNECTIONS)}\n200` }),
    });
    const list = await openclash.connectionsFor!(conn, 'github.com');
    expect(list.map((c) => c.host)).toEqual(['github.com', 'api.github.com']);
    expect(conn.execs()).toEqual(['/usr/bin/curl -s -m 8 -X GET -w \n%{http_code} http://127.0.0.1:9090/connections']);
  });
});

describe('shared helpers', () => {
  it('refuses anything but fixed tokens in detached commands', async () => {
    const conn = new MockConnection({ 'file.exec': () => ({ code: 0 }) });
    await expect(runDetached(conn, ['/etc/init.d/x', 'restart; reboot'])).rejects.toThrow('unsafe');
    expect(conn.calls).toHaveLength(0);
  });

  it('tails a log, a missing one reading as empty', async () => {
    const conn = new MockConnection({
      'file.exec': (p) =>
        (p.params as string[])[2] === '/tmp/a.log' ? { code: 0, stdout: 'one\ntwo\n' } : { code: 1, stderr: 'No such file' },
    });
    expect(await tailLog(conn, '/tmp/a.log', 5000)).toEqual(['one', 'two']);
    expect((conn.calls[0].params!.params as string[]).slice(0, 2)).toEqual(['-n', '1000']);
    expect(await tailLog(conn, '/tmp/b.log')).toEqual([]);
  });
});
