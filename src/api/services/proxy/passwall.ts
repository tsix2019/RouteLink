import type { RouterConnection } from '../../connection/types';
import { uci, type UciSection, type UciValues } from '../../uci';
import type { UbusCall } from '../../ubus/types';
import { ActionError } from '../action-error';
import {
  anyMatch,
  commit,
  LOG_LINES,
  ofType,
  portOf,
  processCommands,
  readConfig,
  requireMode,
  runDetached,
  str,
  tailLog,
  type ProxyNode,
  type ProxyNodes,
  type ProxyService,
  type ProxyStatus,
} from './types';

/**
 * Passwall (Openwrt-Passwall/openwrt-passwall), uci `passwall`: the first `global` section has the switch
 * (`enabled`), the node (`node`; `tcp_node` before the 2025 rework) and the proxy mode. Current releases
 * pick the mode from a preset (`proxy_mode_preset`), which LuCI expands into the options app.sh reads
 * (`tcp_proxy_mode`, `udp_proxy_mode`, `chn_list`, `use_gfw_list`, …); the app writes the same expansion.
 * Older releases (4.x) kept the whole mode in `tcp_proxy_mode` (global, gfwlist, chnroute, …).
 */

export const PASSWALL_PRESETS = ['gfw', 'chn_whitelist', 'return_chn', 'global'] as const;
export const PASSWALL_LEGACY_MODES = ['global', 'gfwlist', 'chnroute', 'returnhome', 'direct'] as const;
const CONFIG = 'passwall';
const INIT = '/etc/init.d/passwall';
const LOG = '/tmp/log/passwall.log';
const SUBSCRIBE = ['/usr/bin/lua', '/usr/share/passwall/subscribe.lua', 'start', 'all', 'manual'];
/** Its cores run from /tmp/etc/passwall/bin with configs under /tmp/etc/passwall/acl (LuCI's own check). */
const RUNNING = /\/tmp\/etc\/passwall\//;

/** What LuCI's global page sets for each preset (luasrc/model/cbi/passwall/client/global.lua). */
const PRESET_VALUES: Record<(typeof PASSWALL_PRESETS)[number], Record<string, string>> = {
  gfw: { chn_list: '0', tcp_proxy_mode: 'disable', udp_proxy_mode: 'disable' },
  chn_whitelist: { chn_list: 'direct', tcp_proxy_mode: 'proxy', udp_proxy_mode: 'proxy' },
  return_chn: { use_gfw_list: '0', chn_list: 'proxy', tcp_proxy_mode: 'disable', udp_proxy_mode: 'disable' },
  global: { use_gfw_list: '0', chn_list: '0', tcp_proxy_mode: 'proxy', udp_proxy_mode: 'proxy' },
};

type Scheme = 'preset' | 'legacy' | 'custom';

export function modeScheme(g: UciSection | undefined): Scheme {
  if (g?.proxy_mode_preset !== undefined) return 'preset';
  return (PASSWALL_LEGACY_MODES as readonly string[]).includes(str(g?.tcp_proxy_mode) ?? '') ? 'legacy' : 'custom';
}

/** The node option of this release. */
const nodeOption = (g: UciSection | undefined) => (g?.node === undefined && g?.tcp_node !== undefined ? 'tcp_node' : 'node');

const off = (v: string | undefined) => !v || v === 'nil' || v === '_direct';

export function parsePasswallNodes(values: Record<string, UciSection>): ProxyNode[] {
  return ofType(values, 'nodes').map((s) => {
    const host = str(s.address);
    const port = portOf(s.port);
    const type = str(s.type);
    const protocol = str(s.protocol);
    const node: ProxyNode = {
      id: s['.name'],
      name: str(s.remarks) ?? (host ? `${host}${port ? `:${port}` : ''}` : s['.name']),
    };
    const label = type && protocol ? `${type} ${protocol.replace(/^_/, '')}` : type;
    if (label) node.type = label;
    if (host) node.host = host;
    if (port) node.port = port;
    return node;
  });
}

export function parsePasswallStatus(values: Record<string, UciSection>, commands?: string[]): ProxyStatus {
  const g = ofType(values, 'global')[0];
  const scheme = modeScheme(g);
  const nodeId = str(g?.[nodeOption(g)]);
  const status: ProxyStatus = {
    plugin: 'passwall',
    enabled: str(g?.enabled) === '1',
    running: anyMatch(commands, RUNNING),
    modes: scheme === 'preset' ? PASSWALL_PRESETS : scheme === 'legacy' ? PASSWALL_LEGACY_MODES : [],
  };
  const mode = scheme === 'preset' ? str(g?.proxy_mode_preset) : scheme === 'legacy' ? str(g?.tcp_proxy_mode) : undefined;
  if (mode) status.mode = mode;
  if (!off(nodeId)) {
    status.node = parsePasswallNodes(values).find((n) => n.id === nodeId)?.name ?? nodeId;
  }
  return status;
}

/** uci changes for a mode, as LuCI writes them; options are only deleted where they exist. */
export function passwallModeChanges(g: UciSection, mode: string): UbusCall[] {
  const name = g['.name'];
  const scheme = modeScheme(g);
  if (scheme === 'legacy') {
    requireMode(PASSWALL_LEGACY_MODES, mode);
    return [uci.set(CONFIG, name, { tcp_proxy_mode: mode, udp_proxy_mode: mode })];
  }
  requireMode(scheme === 'preset' ? PASSWALL_PRESETS : [], mode);
  const preset = PRESET_VALUES[mode as (typeof PASSWALL_PRESETS)[number]];
  const drop = ['use_direct_list', 'use_proxy_list', 'use_block_list'];
  if (!('use_gfw_list' in preset)) drop.push('use_gfw_list');
  const values: UciValues = { proxy_mode_preset: mode, ...preset };
  return [
    ...drop.filter((o) => g[o] !== undefined).map((o) => uci.delOption(CONFIG, name, o)),
    uci.set(CONFIG, name, values),
  ];
}

async function globalSection(conn: RouterConnection) {
  const values = await readConfig(conn, CONFIG);
  const g = ofType(values, 'global')[0];
  if (!g) throw new ActionError('proxy-command', 'passwall global section missing');
  return { values, g };
}

const restart = (conn: RouterConnection) => runDetached(conn, [INIT, 'restart']);

async function setEnabled(conn: RouterConnection, on: boolean) {
  const { g } = await globalSection(conn);
  await commit(conn, [uci.set(CONFIG, g['.name'], { enabled: on ? '1' : '0' })]);
  await runDetached(conn, [INIT, on ? 'restart' : 'stop']);
}

async function selectNode(conn: RouterConnection, id: string) {
  const { values, g } = await globalSection(conn);
  if (values[id]?.['.type'] !== 'nodes') throw new ActionError('proxy-command', `unknown node ${id}`);
  await commit(conn, [uci.set(CONFIG, g['.name'], { [nodeOption(g)]: id })]);
  if (str(g.enabled) === '1') await restart(conn);
}

async function setMode(conn: RouterConnection, mode: string) {
  const { g } = await globalSection(conn);
  await commit(conn, passwallModeChanges(g, mode));
  if (str(g.enabled) === '1') await restart(conn);
}

export const passwall: ProxyService = {
  plugin: 'passwall',
  getStatus: async (conn) => {
    const [values, commands] = await Promise.all([readConfig(conn, CONFIG), processCommands(conn)]);
    return parsePasswallStatus(values, commands);
  },
  listNodes: async (conn): Promise<ProxyNodes> => {
    const values = await readConfig(conn, CONFIG);
    const g = ofType(values, 'global')[0];
    const now = str(g?.[nodeOption(g)]);
    return {
      groups: [
        {
          name: 'main',
          type: 'main',
          selectable: true,
          nodes: parsePasswallNodes(values),
          ...(!off(now) ? { now } : {}),
        },
      ],
    };
  },
  setEnabled,
  setMode,
  selectNode,
  restart,
  updateSubscription: (conn) => runDetached(conn, SUBSCRIBE),
  getLog: (conn, tail = LOG_LINES) => tailLog(conn, LOG, tail),
};
