import type { UciSection } from '../../uci';
import { DEMO_REACH } from './control';
import type { DemoState } from './state';

/**
 * The three proxy plugins on the demo router: OpenClash (running, with a Clash controller answering curl),
 * SSR Plus (installed, off) and Passwall (running). Nodes, hosts and secrets are made up.
 */

type Exec = (s: DemoState, args: string[], now: number) => { code: number; stdout?: string; stderr?: string };

const section = (name: string, type: string, values: Record<string, string | string[]>, anonymous = false) =>
  ({ '.name': name, '.type': type, '.anonymous': anonymous, ...values }) as UciSection;

const CLASH_SECRET = 'demo-dashboard-secret';
const CLASH_PORT = '9090';
const CLASH_CONFIGS = ['Demo-Airport.yaml', 'Backup.yaml'];

/** Clash proxies: [name, type, base delay in ms (0: times out)]. */
const CLASH_NODES: [string, string, number][] = [
  ['HK 01', 'Shadowsocks', 38],
  ['HK 02', 'Shadowsocks', 44],
  ['JP 01', 'Vmess', 72],
  ['SG 01', 'Trojan', 91],
  ['US 01', 'Hysteria2', 168],
  ['TW 01', 'Vless', 0],
];
const CLASH_GROUPS: [name: string, type: string, members: string[]][] = [
  ['Proxy', 'Selector', ['Auto', 'HK 01', 'HK 02', 'JP 01', 'SG 01', 'US 01', 'TW 01', 'DIRECT']],
  ['Auto', 'URLTest', ['HK 01', 'HK 02', 'JP 01', 'SG 01', 'US 01', 'TW 01']],
  ['Streaming', 'Selector', ['Proxy', 'HK 01', 'JP 01', 'SG 01', 'US 01']],
  ['Final', 'Selector', ['Proxy', 'DIRECT']],
];

export interface DemoProxy {
  /** The Clash core's selections (Selector groups) and mode, as the controller reports them. */
  clash: { selected: Record<string, string>; mode: string; delays: Record<string, number> };
  logs: Record<'openclash' | 'ssrplus' | 'passwall', string[]>;
}

export function createDemoProxy(): DemoProxy {
  return {
    clash: { selected: { Proxy: 'Auto', Streaming: 'HK 01', Final: 'Proxy' }, mode: 'rule', delays: {} },
    logs: {
      openclash: [
        '2026-12-23 08:00:01 Step 1: Get The Configuration...',
        '2026-12-23 08:00:02 Step 2: Check The Core Status...',
        '2026-12-23 08:00:04 Step 3: Modify The Config File...',
        '2026-12-23 08:00:07 Step 4: Start Running The Clash Core...',
        '2026-12-23 08:00:09 OpenClash Start Successful!',
      ],
      ssrplus: ['2026-12-22 21:14:03: Shadowsocksr Plus+ stopped.'],
      passwall: [
        '2026-12-23 08:01:10: 开始运行脚本！',
        '2026-12-23 08:01:11: TCP 默认节点：Xray vless [JP-Osaka]',
        '2026-12-23 08:01:12: 运行完成！',
      ],
    },
  };
}

export const createProxyUci = (): Record<string, Record<string, UciSection>> => ({
  openclash: {
    config: section('config', 'openclash', {
      enable: '1',
      en_mode: 'fake-ip',
      operation_mode: 'fake-ip',
      proxy_mode: 'rule',
      cn_port: CLASH_PORT,
      dashboard_password: CLASH_SECRET,
      config_path: `/etc/openclash/config/${CLASH_CONFIGS[0]}`,
    }),
    cfg_sub0: section(
      'cfg_sub0',
      'config_subscribe',
      { enabled: '1', name: 'Demo-Airport', address: 'https://sub.example.com/demo' },
      true,
    ),
  },
  shadowsocksr: {
    cfg_global: section('cfg_global', 'global', { global_server: 'nil', run_mode: 'router', threads: '0' }, true),
    cfg_sub: section('cfg_sub', 'server_subscribe', { auto_update: '1', proxy: '0' }, true),
    cfg_srv1: section(
      'cfg_srv1',
      'servers',
      {
        alias: 'HK-Demo-01',
        type: 'ss',
        server: 'hk1.example.net',
        server_port: '8388',
        encrypt_method_ss: 'aes-256-gcm',
        password: 'demo-ss-password',
      },
      true,
    ),
    cfg_srv2: section(
      'cfg_srv2',
      'servers',
      {
        alias: 'JP-Demo-02',
        type: 'v2ray',
        v2ray_protocol: 'vmess',
        server: '198.51.100.24',
        server_port: '443',
        vmess_id: '00000000-0000-4000-8000-000000000000',
      },
      true,
    ),
    cfg_srv3: section(
      'cfg_srv3',
      'servers',
      { type: 'trojan', server: 'us.example.net', server_port: '443', password: 'demo-trojan' },
      true,
    ),
  },
  passwall: {
    cfg_global: section(
      'cfg_global',
      'global',
      {
        enabled: '1',
        node: 'nodeJP',
        proxy_mode_preset: 'chn_whitelist',
        chn_list: 'direct',
        tcp_proxy_mode: 'proxy',
        udp_proxy_mode: 'proxy',
        use_direct_list: '1',
        use_proxy_list: '1',
        use_block_list: '1',
        use_gfw_list: '1',
        localhost_proxy: '1',
      },
      true,
    ),
    nodeHK: section('nodeHK', 'nodes', {
      remarks: 'HK-Hong Kong',
      type: 'Xray',
      protocol: 'vmess',
      address: 'hk.example.org',
      port: '443',
      uuid: '11111111-1111-4111-8111-111111111111',
    }),
    nodeJP: section('nodeJP', 'nodes', {
      remarks: 'JP-Osaka',
      type: 'Xray',
      protocol: 'vless',
      address: '203.0.113.80',
      port: '8443',
      uuid: '22222222-2222-4222-8222-222222222222',
    }),
    nodeSG: section('nodeSG', 'nodes', {
      remarks: 'SG-Singapore',
      type: 'SS-Rust',
      address: 'sg.example.org',
      port: '8388',
      password: 'demo-passwall',
    }),
  },
});

export const PROXY_SERVICES: DemoState['services'] = {
  openclash: { enabled: true, running: true, start: 99 },
  shadowsocksr: { enabled: true, running: false, start: 95 },
  passwall: { enabled: true, running: true, start: 99 },
};

export const PROXY_FILES: Record<string, number> = {
  '/etc/config/openclash': 4210,
  '/etc/init.d/openclash': 194_982,
  '/etc/config/shadowsocksr': 1_904,
  '/etc/init.d/shadowsocksr': 107_726,
  '/etc/config/passwall': 6_449,
  '/etc/init.d/passwall': 2_065,
};

export function demoProxyList(path: string): { name: string; type: string }[] | null {
  return path === '/etc/openclash/config' ? CLASH_CONFIGS.map((name) => ({ name, type: 'file' })) : null;
}

const INITS: Record<string, { service: string; enabled: (s: DemoState) => boolean; log: keyof DemoProxy['logs'] }> =
  {
    '/etc/init.d/openclash': {
      service: 'openclash',
      enabled: (s) => s.uci.openclash?.config?.enable === '1',
      log: 'openclash',
    },
    '/etc/init.d/shadowsocksr': {
      service: 'shadowsocksr',
      enabled: (s) => {
        const g = Object.values(s.uci.shadowsocksr ?? {}).find((x) => x['.type'] === 'global');
        return !!g && g.global_server !== 'nil';
      },
      log: 'ssrplus',
    },
    '/etc/init.d/passwall': {
      service: 'passwall',
      enabled: (s) => Object.values(s.uci.passwall ?? {}).some((x) => x['.type'] === 'global' && x.enabled === '1'),
      log: 'passwall',
    },
  };

const LOGS: Record<string, keyof DemoProxy['logs']> = {
  '/tmp/openclash.log': 'openclash',
  '/var/log/ssrplus.log': 'ssrplus',
  '/tmp/log/passwall.log': 'passwall',
};

function stamp(now: number) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
}

function log(s: DemoState, plugin: keyof DemoProxy['logs'], now: number, line: string) {
  const lines = s.proxy.logs[plugin];
  lines.push(`${stamp(now)} ${line}`);
  if (lines.length > 500) lines.splice(0, lines.length - 500);
}

/** `sh -c "<fixed command> >… 2>&1 </dev/null &"`, as the proxy services start init actions and scripts. */
function shell(s: DemoState, args: string[], now: number) {
  if (args[0] !== '-c' || !args[1]) return { code: 2, stderr: 'sh: unsupported' };
  const argv = args[1].split(/\s+/).filter((t) => t && !/^[<>]|^2>&1$|^&$/.test(t));
  const init = INITS[argv[0]];
  if (init) {
    const svc = s.services[init.service];
    if (!svc) return { code: 127, stderr: `sh: ${argv[0]}: not found` };
    switch (argv[1]) {
      case 'start':
      case 'restart':
        svc.running = init.enabled(s);
        log(s, init.log, now, svc.running ? `${init.service} started` : `${init.service} is disabled, not starting`);
        break;
      case 'stop':
        svc.running = false;
        log(s, init.log, now, `${init.service} stopped`);
        break;
      case 'enable':
      case 'disable':
        svc.enabled = argv[1] === 'enable';
        break;
      default:
        return { code: 1, stderr: 'unsupported' };
    }
    return { code: 0 };
  }
  const script = argv.join(' ');
  if (script === '/usr/share/openclash/openclash.sh') {
    log(s, 'openclash', now, 'Config File【Demo-Airport】No Change, Do Nothing!');
    return { code: 0 };
  }
  if (script === '/usr/bin/lua /usr/share/shadowsocksr/subscribe.lua') {
    log(s, 'ssrplus', now, '订阅更新成功：3 个节点');
    return { code: 0 };
  }
  if (script === '/usr/bin/lua /usr/share/passwall/subscribe.lua start all manual') {
    log(s, 'passwall', now, '[demo] 订阅完毕，节点无变化。');
    return { code: 0 };
  }
  return { code: 127, stderr: `sh: ${argv[0]}: not found` };
}

function tail(s: DemoState, args: string[]) {
  const n = Number(args[1]);
  const plugin = LOGS[args[2]];
  if (args[0] !== '-n' || !plugin) return { code: 1, stderr: `tail: can't open '${args[2]}': No such file or directory` };
  const lines = s.proxy.logs[plugin].slice(-Math.max(1, n || 10));
  return { code: 0, stdout: lines.length ? `${lines.join('\n')}\n` : '' };
}

/** Delays move a little with time; TW 01 never answers. */
function clashDelay(name: string, now: number): number {
  const base = CLASH_NODES.find((n) => n[0] === name)?.[2];
  if (base === undefined) return name === 'DIRECT' ? 3 : 0;
  return base ? base + (Math.floor(now / 1000) % 7) : 0;
}

function clashProxies(s: DemoState) {
  const proxies: Record<string, unknown> = {
    DIRECT: { name: 'DIRECT', type: 'Direct', history: [] },
    REJECT: { name: 'REJECT', type: 'Reject', history: [] },
  };
  for (const [name, type] of CLASH_NODES) {
    const d = s.proxy.clash.delays[name];
    proxies[name] = { name, type, history: d === undefined ? [] : [{ time: '2026-12-23T08:00:00Z', delay: d }] };
  }
  for (const [name, type, members] of CLASH_GROUPS) {
    const now =
      type === 'URLTest'
        ? (members.filter((m) => clashDelay(m, 0) > 0).sort((a, b) => clashDelay(a, 0) - clashDelay(b, 0))[0] ??
          members[0])
        : (s.proxy.clash.selected[name] ?? members[0]);
    proxies[name] = { name, type, now, all: members, history: [] };
  }
  const groups = CLASH_GROUPS.map((g) => g[0]);
  proxies.GLOBAL = {
    name: 'GLOBAL',
    type: 'Selector',
    now: s.proxy.clash.selected.GLOBAL ?? 'Proxy',
    all: [...groups, ...CLASH_NODES.map((n) => n[0]), 'DIRECT', 'REJECT'],
    history: [],
  };
  return { proxies };
}

/** `curl -sI` from the router (design D): names under .invalid do not resolve, every other site answers. */
function httpHead(url: string | undefined) {
  const host = /^https?:\/\/([^/:]+)/.exec(url ?? '')?.[1] ?? '';
  return host.endsWith('.invalid') ? { code: 6, stdout: '000' } : { code: 0, stdout: '200' };
}

/** What the Clash core reports under /connections: the laptop on GitHub through the proxy, Baidu direct. */
function clashConnections(s: DemoState) {
  const laptop = s.devices.find((d) => d.hostname === DEMO_REACH.ok);
  const conn = (id: string, host: string, ip: string, chains: string[], rule: string, rulePayload: string) => ({
    id,
    metadata: {
      network: 'tcp',
      type: 'Redir',
      sourceIP: laptop!.ip,
      destinationIP: ip,
      sourcePort: '52101',
      destinationPort: '443',
      host,
    },
    upload: 18_200,
    download: 942_000,
    start: '2026-12-23T08:10:00Z',
    chains,
    rule,
    rulePayload,
  });
  return {
    downloadTotal: 0,
    uploadTotal: 0,
    connections: laptop?.online
      ? [
          conn('c1', 'github.com', '198.51.100.81', ['HK 01', 'Auto', 'Proxy'], 'DomainSuffix', 'github.com'),
          conn('c2', 'www.baidu.com', '198.51.100.82', ['DIRECT'], 'GeoSite', 'cn'),
        ]
      : [],
  };
}

const reply = (status: number, body: unknown = '') => ({
  code: 0,
  stdout: `${typeof body === 'string' ? body : JSON.stringify(body)}\n${status}`,
});

/** curl against the demo Clash controller on 127.0.0.1:9090, only while OpenClash runs. */
function curl(s: DemoState, args: string[], now: number) {
  const url = args[args.length - 1];
  if (args[0] === '-sI') return httpHead(url);
  const method = args[args.indexOf('-X') + 1] ?? 'GET';
  const auth = args.find((a) => a.startsWith('Authorization: Bearer '));
  const data = args.includes('-d') ? args[args.indexOf('-d') + 1] : undefined;
  const m = /^http:\/\/127\.0\.0\.1:(\d+)(\/[^?]*)(\?.*)?$/.exec(url ?? '');
  if (!m || m[1] !== CLASH_PORT || !s.services.openclash?.running) return { code: 7, stdout: '\n000' };
  if (auth !== `Authorization: Bearer ${CLASH_SECRET}`) return reply(401, { message: 'Unauthorized' });
  const path = m[2].split('/').map((p) => decodeURIComponent(p));
  const body = data ? (JSON.parse(data) as Record<string, unknown>) : {};

  if (method === 'GET' && m[2] === '/proxies') return reply(200, clashProxies(s));
  if (method === 'GET' && m[2] === '/connections') return reply(200, clashConnections(s));
  if (method === 'PATCH' && m[2] === '/configs') {
    if (typeof body.mode === 'string') s.proxy.clash.mode = body.mode;
    return reply(204);
  }
  if (path[1] === 'proxies' && path.length === 3 && method === 'PUT') {
    const group = CLASH_GROUPS.find((g) => g[0] === path[2]);
    const all = path[2] === 'GLOBAL' ? (clashProxies(s).proxies.GLOBAL as { all: string[] }).all : group?.[2];
    if (!all) return reply(404, { message: 'resource not found' });
    if ((group && group[1] !== 'Selector') || !all.includes(String(body.name))) {
      return reply(400, { message: 'Selector update error: proxy not exist' });
    }
    s.proxy.clash.selected[path[2]] = String(body.name);
    return reply(204);
  }
  if (path[1] === 'group' && path[3] === 'delay' && method === 'GET') {
    const group = CLASH_GROUPS.find((g) => g[0] === path[2]);
    if (!group) return reply(404, { message: 'resource not found' });
    const out: Record<string, number> = {};
    for (const member of group[2]) {
      const d = clashDelay(member, now);
      if (CLASH_NODES.some((n) => n[0] === member)) s.proxy.clash.delays[member] = d;
      if (d > 0) out[member] = d;
    }
    return reply(200, out);
  }
  if (path[1] === 'proxies' && path[3] === 'delay' && method === 'GET') {
    const d = clashDelay(path[2], now);
    s.proxy.clash.delays[path[2]] = d;
    return d > 0 ? reply(200, { delay: d }) : reply(504, { message: 'Timeout' });
  }
  return reply(404, { message: 'resource not found' });
}

export const proxyCommands: Record<string, Exec> = {
  '/bin/sh': shell,
  '/usr/bin/tail': (s, args) => tail(s, args),
  '/usr/bin/curl': curl,
};

/** Processes the plugins run while they are up (added to the demo's process list). */
export function demoProxyProcesses(s: DemoState) {
  const out: { PID: string; PPID: string; USER: string; STAT: string; VSZ: string; '%MEM': string; '%CPU': string; COMMAND: string }[] = [];
  const add = (pid: number, command: string, vsz: number) =>
    out.push({ PID: String(pid), PPID: '1', USER: 'root', STAT: 'S', VSZ: String(vsz), '%MEM': '7%', '%CPU': '1%', COMMAND: command });
  if (s.services.openclash?.running) {
    const path = String(s.uci.openclash?.config?.config_path ?? '').split('/').pop();
    add(5101, `/etc/openclash/clash -d /etc/openclash -f /etc/openclash/${path}`, 742_312);
  }
  if (s.services.shadowsocksr?.running) add(5201, '/usr/bin/ss-redir -c /var/etc/ssrplus/tcp-only-ssr-retcp.json -f /var/run/ssr-retcp.pid', 8_120);
  if (s.services.passwall?.running) add(5301, '/tmp/etc/passwall/bin/xray run -c /tmp/etc/passwall/acl/default/global.json', 61_440);
  return out;
}
