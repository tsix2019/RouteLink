import type { RouterConnection } from '../../connection/types';
import { uci, type UciSection } from '../../uci';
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
 * SSR Plus (fw876/helloworld luci-app-ssr-plus), uci `shadowsocksr`: the first `global` section's
 * `global_server` is the main node (a `servers` section, or "nil" = off) and `run_mode` the mode
 * (gfw / router / all; "oversea" was dropped and the init script turns it into "router"). The init script
 * reads the config on start, so every change restarts it.
 */

export const SSRPLUS_MODES = ['gfw', 'router', 'all'] as const;
const CONFIG = 'shadowsocksr';
const INIT = '/etc/init.d/shadowsocksr';
const LOG = '/var/log/ssrplus.log';
const SUBSCRIBE = ['/usr/bin/lua', '/usr/share/shadowsocksr/subscribe.lua'];
/** LuCI's own check: the redirect instance's config is named …ssr-retcp…; its files live in /var/etc/ssrplus. */
const RUNNING = /ssr-retcp|\/var\/etc\/ssrplus\//;

const OFF = 'nil';

/** Display fields only; passwords, keys and UUIDs stay out. */
export function parseSsrNodes(values: Record<string, UciSection>): ProxyNode[] {
  return ofType(values, 'servers').map((s) => {
    const host = str(s.server);
    const port = portOf(s.server_port);
    const type = str(s.v2ray_protocol) ?? str(s.type);
    const node: ProxyNode = {
      id: s['.name'],
      name: str(s.alias) ?? (host ? `${host}${port ? `:${port}` : ''}` : s['.name']),
    };
    if (type) node.type = type;
    if (host) node.host = host;
    if (port) node.port = port;
    return node;
  });
}

export function parseSsrStatus(values: Record<string, UciSection>, commands?: string[]): ProxyStatus {
  const g = ofType(values, 'global')[0];
  const server = str(g?.global_server) ?? OFF;
  const nodes = parseSsrNodes(values);
  const current = server !== OFF ? nodes.find((n) => n.id === server) : undefined;
  const rawMode = str(g?.run_mode) ?? 'router';
  const mode = rawMode === 'oversea' ? 'router' : rawMode;
  const status: ProxyStatus = {
    plugin: 'ssrplus',
    enabled: server !== OFF,
    running: anyMatch(commands, RUNNING),
    modes: SSRPLUS_MODES,
  };
  if ((SSRPLUS_MODES as readonly string[]).includes(mode)) status.mode = mode;
  if (current) status.node = current.name;
  else if (server !== OFF) status.node = server;
  return status;
}

async function globalSection(conn: RouterConnection) {
  const values = await readConfig(conn, CONFIG);
  const g = ofType(values, 'global')[0];
  if (!g) throw new ActionError('proxy-command', 'shadowsocksr global section missing');
  return { values, name: g['.name'], g };
}

const restart = (conn: RouterConnection) => runDetached(conn, [INIT, 'restart']);

async function setGlobal(conn: RouterConnection, values: Record<string, string>) {
  const { name } = await globalSection(conn);
  await commit(conn, [uci.set(CONFIG, name, values)]);
  await restart(conn);
}

/**
 * SSR Plus has no separate switch: on means a main server. Switching on picks the first node, as LuCI's
 * main server list offers nothing better to fall back to.
 */
async function setEnabled(conn: RouterConnection, on: boolean) {
  const { values, name, g } = await globalSection(conn);
  if (!on) {
    await commit(conn, [uci.set(CONFIG, name, { global_server: OFF })]);
    await runDetached(conn, [INIT, 'stop']);
    return;
  }
  const current = str(g.global_server);
  if (current && current !== OFF) return restart(conn);
  const first = parseSsrNodes(values)[0];
  if (!first) throw new ActionError('proxy-no-node');
  await commit(conn, [uci.set(CONFIG, name, { global_server: first.id })]);
  await restart(conn);
}

async function selectNode(conn: RouterConnection, id: string) {
  const values = await readConfig(conn, CONFIG);
  if (values[id]?.['.type'] !== 'servers') throw new ActionError('proxy-command', `unknown node ${id}`);
  await setGlobal(conn, { global_server: id });
}

async function setMode(conn: RouterConnection, mode: string) {
  requireMode(SSRPLUS_MODES, mode);
  await setGlobal(conn, { run_mode: mode });
}

export const ssrplus: ProxyService = {
  plugin: 'ssrplus',
  getStatus: async (conn) => {
    const [values, commands] = await Promise.all([readConfig(conn, CONFIG), processCommands(conn)]);
    return parseSsrStatus(values, commands);
  },
  listNodes: async (conn): Promise<ProxyNodes> => {
    const values = await readConfig(conn, CONFIG);
    const server = str(ofType(values, 'global')[0]?.global_server);
    return {
      groups: [
        {
          name: 'main',
          type: 'main',
          selectable: true,
          nodes: parseSsrNodes(values),
          ...(server && server !== OFF ? { now: server } : {}),
        },
      ],
    };
  },
  setEnabled,
  setMode,
  selectNode,
  restart,
  // subscribe.lua prints its progress; LuCI sends it to the plugin's log the same way.
  updateSubscription: (conn) => runDetached(conn, SUBSCRIBE, LOG),
  getLog: (conn, tail = LOG_LINES) => tailLog(conn, LOG, tail),
};
