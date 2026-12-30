import type { RouterConnection } from '../../connection/types';
import { uci, type UciSection } from '../../uci';
import type { UbusCall } from '../../ubus/types';
import { ActionError } from '../action-error';
import {
  anyMatch,
  commit,
  exec,
  LOG_LINES,
  processCommands,
  readConfig,
  requireMode,
  runDetached,
  str,
  tailLog,
  type Delays,
  type ProxyConnection,
  type ProxyGroup,
  type ProxyNodes,
  type ProxyService,
  type ProxyStatus,
} from './types';

/**
 * OpenClash (vernesong/OpenClash): uci `openclash.config` holds the switch (`enable`), the config file
 * (`config_path`), the proxy mode (`proxy_mode`: rule / global / direct) and the operation mode (`en_mode`).
 * Groups and node choices live in the running Clash core, behind its external controller (REST API on
 * `cn_port`, secret `dashboard_password`), which OpenClash binds to 0.0.0.0.
 *
 * The controller is called from the router itself (curl to 127.0.0.1 through `file exec`) rather than from
 * the phone: the app may reach the router through a forwarded HTTPS port or a tunnel where the controller's
 * port is not reachable, it needs no extra TLS/trust handling, and the secret never leaves the router.
 */

export const OPENCLASH_MODES = ['rule', 'global', 'direct'] as const;
const CONFIG = 'openclash';
const SECTION = 'config';
const INIT = '/etc/init.d/openclash';
const LOG = '/tmp/openclash.log';
const CONFIG_DIR = '/etc/openclash/config';
const SUBSCRIBE = '/usr/share/openclash/openclash.sh';
const DELAY_URL = 'http://www.gstatic.com/generate_204';
/** The core as procd starts it: `/etc/openclash/clash -d /etc/openclash -f …`. */
const CORE = /\/etc\/openclash\/clash(\s|$)/;

const settings = (values: Record<string, UciSection>): UciSection | undefined =>
  values[SECTION] ?? Object.values(values).find((s) => s['.type'] === 'openclash');

const basename = (path: string | undefined) => (path ? path.split('/').pop() : undefined);

export interface Controller {
  port: number;
  secret?: string;
}

export function controllerOf(s: UciSection | undefined): Controller {
  const port = Number(str(s?.cn_port));
  const secret = str(s?.dashboard_password);
  return { port: Number.isInteger(port) && port > 0 ? port : 9090, ...(secret ? { secret } : {}) };
}

/** curl's argv for one controller request; the response ends with a line holding the HTTP status. */
export function controllerArgs(c: Controller, method: 'GET' | 'PUT' | 'PATCH', path: string, body?: unknown) {
  const args = ['-s', '-m', '8', '-X', method, '-w', '\n%{http_code}'];
  if (c.secret) args.push('-H', `Authorization: Bearer ${c.secret}`);
  if (body !== undefined) args.push('-H', 'Content-Type: application/json', '-d', JSON.stringify(body));
  args.push(`http://127.0.0.1:${c.port}${path}`);
  return args;
}

export function parseCurl(stdout: string): { status: number; body: string } {
  const at = stdout.lastIndexOf('\n');
  const status = Number(stdout.slice(at + 1).trim());
  return { status: Number.isInteger(status) ? status : 0, body: at >= 0 ? stdout.slice(0, at) : '' };
}

async function request<T>(
  conn: RouterConnection,
  c: Controller,
  method: 'GET' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<T | null> {
  const r = await exec(conn, '/usr/bin/curl', controllerArgs(c, method, path, body), 15_000);
  const { status, body: text } = parseCurl(r.stdout);
  if (r.code !== 0 || status < 200 || status >= 300) {
    throw new ActionError('proxy-controller', status ? `HTTP ${status}` : r.stderr || `curl exit ${r.code}`);
  }
  if (!text.trim()) return null;
  return JSON.parse(text) as T;
}

interface ClashProxy {
  name?: string;
  type?: string;
  now?: string;
  all?: string[];
  history?: { delay?: number }[];
}

const lastDelay = (p: ClashProxy | undefined): number | null | undefined => {
  const h = p?.history;
  if (!h?.length) return undefined;
  const d = Number(h[h.length - 1].delay);
  return d > 0 ? d : null;
};

/**
 * `GET /proxies`: every proxy and group. Groups (entries with `all`) come in config order, which GLOBAL's
 * member list keeps; GLOBAL itself only matters in global mode.
 */
export function parseProxies(raw: unknown, mode?: string): ProxyGroup[] {
  const proxies = ((raw as { proxies?: Record<string, ClashProxy> })?.proxies ?? {}) as Record<string, ClashProxy>;
  const isGroup = (name: string) => Array.isArray(proxies[name]?.all);
  const order = (proxies.GLOBAL?.all ?? []).filter(isGroup);
  for (const name of Object.keys(proxies)) if (isGroup(name) && !order.includes(name) && name !== 'GLOBAL') order.push(name);
  if (mode === 'global' && isGroup('GLOBAL')) order.unshift('GLOBAL');
  return order.map((name) => {
    const g = proxies[name];
    const group: ProxyGroup = {
      name,
      type: g.type ?? 'Selector',
      selectable: /^selector$/i.test(g.type ?? ''),
      nodes: (g.all ?? []).map((member) => {
        const p = proxies[member];
        const delay = lastDelay(p);
        return {
          id: member,
          name: member,
          ...(p?.type ? { type: p.type } : {}),
          ...(delay !== undefined ? { delayMs: delay } : {}),
        };
      }),
    };
    if (g.now) group.now = g.now;
    return group;
  });
}

/** The node a user would call "current": the first selector group's choice (GLOBAL's in global mode). */
export function currentNode(groups: ProxyGroup[]): string | undefined {
  return (groups.find((g) => g.selectable) ?? groups[0])?.now;
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const bytes = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** `GET /connections`: the connections to `host` or one of its subdomains. */
export function parseClashConnections(raw: unknown, host: string): ProxyConnection[] {
  const want = host.toLowerCase();
  const list = (raw as { connections?: unknown } | null)?.connections;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): ProxyConnection[] => {
    const c = (item ?? {}) as Record<string, unknown>;
    const m = (c.metadata ?? {}) as Record<string, unknown>;
    const name = text(m.host)?.toLowerCase();
    if (!name || (name !== want && !name.endsWith(`.${want}`))) return [];
    return [
      {
        host: name,
        sourceIp: text(m.sourceIP),
        destinationIp: text(m.destinationIP),
        network: text(m.network),
        chains: Array.isArray(c.chains) ? c.chains.map(String) : [],
        rule: text(c.rule),
        rulePayload: text(c.rulePayload),
        upload: bytes(c.upload),
        download: bytes(c.download),
      },
    ];
  });
}

async function load(conn: RouterConnection) {
  const values = await readConfig(conn, CONFIG);
  const s = settings(values);
  if (!s) throw new ActionError('proxy-command', 'openclash.config missing');
  return s;
}

async function getStatus(conn: RouterConnection): Promise<ProxyStatus> {
  const [s, commands] = await Promise.all([load(conn), processCommands(conn)]);
  const mode = str(s.proxy_mode);
  const status: ProxyStatus = {
    plugin: 'openclash',
    enabled: str(s.enable) === '1',
    running: anyMatch(commands, CORE),
    modes: OPENCLASH_MODES,
  };
  if (mode && (OPENCLASH_MODES as readonly string[]).includes(mode)) status.mode = mode;
  const config = basename(str(s.config_path));
  if (config) status.config = config;
  const op = str(s.en_mode) ?? str(s.operation_mode);
  if (op) status.operationMode = op;
  if (status.running) {
    try {
      const node = currentNode(parseProxies(await request(conn, controllerOf(s), 'GET', '/proxies'), mode));
      if (node) status.node = node;
    } catch {
      // the core is still starting, or curl is missing: the status shows without a node
    }
  }
  return status;
}

async function listNodes(conn: RouterConnection): Promise<ProxyNodes> {
  const s = await load(conn);
  try {
    return { groups: parseProxies(await request(conn, controllerOf(s), 'GET', '/proxies'), str(s.proxy_mode)) };
  } catch {
    return { groups: [], unavailable: true };
  }
}

const restart = (conn: RouterConnection) => runDetached(conn, [INIT, 'restart']);

async function setEnabled(conn: RouterConnection, on: boolean) {
  await commit(conn, [uci.set(CONFIG, SECTION, { enable: on ? '1' : '0' })]);
  if (on) {
    await runDetached(conn, [INIT, 'enable']);
    await restart(conn);
  } else {
    await runDetached(conn, [INIT, 'stop']);
  }
}

/** Saved for the next start, and switched in the running core at once (no restart needed). */
async function setMode(conn: RouterConnection, mode: string) {
  requireMode(OPENCLASH_MODES, mode);
  const s = await load(conn);
  await commit(conn, [uci.set(CONFIG, SECTION, { proxy_mode: mode })]);
  if (str(s.enable) !== '1') return;
  try {
    await request(conn, controllerOf(s), 'PATCH', '/configs', { mode });
  } catch {
    // not running: the next start reads the saved mode
  }
}

/** A selector group's choice, in the running core (the core keeps it across restarts in its cache). */
async function selectNode(conn: RouterConnection, id: string, group?: string) {
  if (!group) throw new ActionError('proxy-command', 'group required');
  const s = await load(conn);
  await request(conn, controllerOf(s), 'PUT', `/proxies/${encodeURIComponent(group)}`, { name: id });
}

/** mihomo's group test (`/group/{name}/delay`); else one request per node of the group. */
async function testLatency(conn: RouterConnection, group?: string): Promise<Delays> {
  const s = await load(conn);
  const c = controllerOf(s);
  const groups = parseProxies(await request(conn, c, 'GET', '/proxies'), str(s.proxy_mode));
  const target = groups.find((g) => g.name === group) ?? groups[0];
  if (!target) return {};
  const query = `?timeout=5000&url=${encodeURIComponent(DELAY_URL)}`;
  const out: Delays = Object.fromEntries(target.nodes.map((n) => [n.id, null]));
  try {
    const r = await request<Record<string, number>>(
      conn,
      c,
      'GET',
      `/group/${encodeURIComponent(target.name)}/delay${query}`,
    );
    for (const [name, delay] of Object.entries(r ?? {})) if (name in out) out[name] = delay > 0 ? delay : null;
    return out;
  } catch {
    // Clash premium / older cores: per node
  }
  const nodes = target.nodes.slice(0, 40);
  const calls: UbusCall[] = nodes.map((n) => ({
    object: 'file',
    method: 'exec',
    params: {
      command: '/usr/bin/curl',
      params: controllerArgs(c, 'GET', `/proxies/${encodeURIComponent(n.id)}/delay${query}`),
    },
  }));
  const results = await conn.batch(calls, { timeoutMs: 60_000 });
  results.forEach((r, i) => {
    if (!r.ok) return;
    const { status, body } = parseCurl(String((r.data as { stdout?: string }).stdout ?? ''));
    if (status !== 200) return;
    try {
      const d = Number((JSON.parse(body) as { delay?: number }).delay);
      out[nodes[i].id] = d > 0 ? d : null;
    } catch {
      // keep null
    }
  });
  return out;
}

async function listConfigs(conn: RouterConnection): Promise<string[]> {
  try {
    const r = await conn.call<{ entries?: { name: string; type?: string }[] }>('file', 'list', { path: CONFIG_DIR });
    return (r.entries ?? [])
      .filter((e) => e.type !== 'directory' && /\.ya?ml$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

async function selectConfig(conn: RouterConnection, name: string) {
  if (!/^[^/\\]+\.ya?ml$/i.test(name) || name.startsWith('.')) throw new ActionError('proxy-command', name);
  const s = await load(conn);
  await commit(conn, [uci.set(CONFIG, SECTION, { config_path: `${CONFIG_DIR}/${name}` })]);
  if (str(s.enable) === '1') await restart(conn);
}

async function connectionsFor(conn: RouterConnection, host: string): Promise<ProxyConnection[]> {
  const s = await load(conn);
  return parseClashConnections(await request(conn, controllerOf(s), 'GET', '/connections'), host);
}

export const openclash: ProxyService = {
  plugin: 'openclash',
  getStatus,
  listNodes,
  setEnabled,
  setMode,
  selectNode,
  restart,
  updateSubscription: (conn) => runDetached(conn, [SUBSCRIBE]),
  getLog: (conn, tail = LOG_LINES) => tailLog(conn, LOG, tail),
  testLatency,
  listConfigs,
  selectConfig,
  connectionsFor,
};
