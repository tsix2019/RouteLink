import type { RouterConnection } from '../../connection/types';
import { stageAndApply, uci, type UciSection } from '../../uci';
import type { UbusCall } from '../../ubus/types';
import { ActionError } from '../action-error';
import { serviceAction } from '../services';
import { daemonState, exec, parseJson, type DaemonState } from './common';

/**
 * ZeroTier (OpenWrt package `zerotier`). The networks to join and the main switch are in uci; on start the
 * init script turns them into zerotier-one's own config. Two layouts exist:
 * - 24.10+: `config zerotier 'global'` (option enabled) plus one `config network` per network (option id).
 * - up to 23.05: one `config zerotier` section with option enabled and `list join <id>`.
 * Live state (node id, join status, assigned addresses) comes from `zerotier-cli -j`.
 */

export const ZEROTIER_CLI = '/usr/bin/zerotier-cli';
export const ZEROTIER_SERVICE = 'zerotier';
const CONFIG = 'zerotier';
const DAEMON = /(^|\/)zerotier-one(\s|$)/;

export type ZerotierNetworkStatus =
  | 'ok'
  | 'requesting'
  | 'access-denied'
  | 'not-found'
  | 'port-error'
  | 'client-too-old'
  /** In the config but not (yet) known to the running daemon. */
  | 'pending'
  | 'unknown';

export interface ZerotierNetwork {
  /** 16 hex digits, lower case. */
  id: string;
  name?: string;
  status: ZerotierNetworkStatus;
  /** PRIVATE / PUBLIC. */
  type?: string;
  /** "10.147.17.5/24", "fd80:…/88". */
  addresses: string[];
  /** The zt* interface. */
  device?: string;
  /** Listed in uci (joined at every start), as opposed to joined by hand with zerotier-cli. */
  configured: boolean;
}

export interface ZerotierStatus extends DaemonState {
  /** The uci main switch. */
  enabled: boolean;
  /** 10 hex digits. */
  nodeId?: string;
  online?: boolean;
  version?: string;
  networks: ZerotierNetwork[];
}

const NETWORK_ID = /^[0-9a-f]{16}$/;

export const normalizeNetworkId = (id: string) => id.trim().toLowerCase();

/** A ZeroTier network id: exactly 16 hex digits. */
export const isNetworkId = (id: string) => NETWORK_ID.test(normalizeNetworkId(id));

function requireNetworkId(id: string): string {
  const n = normalizeNetworkId(id);
  if (!NETWORK_ID.test(n)) throw new ActionError('remote-network-id', id);
  return n;
}

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s+/) : []).filter(
    (x): x is string => typeof x === 'string' && x !== '',
  );

const ofType = (values: Record<string, UciSection>, type: string) =>
  Object.values(values)
    .filter((s) => s['.type'] === type)
    .sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));

export interface ZerotierConfig {
  /** 24.10+ layout (network sections) or the old `list join`. */
  legacy: boolean;
  /** The section holding the main switch; undefined when the config has none yet. */
  main?: string;
  enabled: boolean;
  /** Network ids in order, with the uci section of each (legacy: the main section). */
  networks: { id: string; section: string }[];
}

export function parseZerotierConfig(values: Record<string, UciSection>): ZerotierConfig {
  const mains = ofType(values, 'zerotier');
  const nets = ofType(values, 'network');
  const legacy = !nets.length && !values.global && mains.some((s) => s.join !== undefined);
  const main = values.global?.['.type'] === 'zerotier' ? values.global : mains[0];
  const networks = legacy
    ? mains.flatMap((s) => list(s.join).map((id) => ({ id: normalizeNetworkId(id), section: s['.name'] })))
    : nets
        .filter((s) => typeof s.id === 'string')
        .map((s) => ({ id: normalizeNetworkId(String(s.id)), section: s['.name'] }));
  return {
    legacy,
    ...(main ? { main: main['.name'] } : {}),
    enabled: main?.enabled === '1',
    networks: networks.filter((n) => NETWORK_ID.test(n.id)),
  };
}

const STATUS: Record<string, ZerotierNetworkStatus> = {
  OK: 'ok',
  REQUESTING_CONFIGURATION: 'requesting',
  ACCESS_DENIED: 'access-denied',
  NOT_FOUND: 'not-found',
  PORT_ERROR: 'port-error',
  CLIENT_TOO_OLD: 'client-too-old',
};

interface RawNetwork {
  id?: string;
  nwid?: string;
  name?: string;
  status?: string;
  type?: string;
  assignedAddresses?: string[];
  portDeviceName?: string;
}

/** `zerotier-cli -j listnetworks`. */
export function parseNetworks(raw: unknown): Omit<ZerotierNetwork, 'configured'>[] {
  if (!Array.isArray(raw)) return [];
  return (raw as RawNetwork[]).flatMap((n) => {
    const id = normalizeNetworkId(String(n.nwid ?? n.id ?? ''));
    if (!NETWORK_ID.test(id)) return [];
    const net: Omit<ZerotierNetwork, 'configured'> = {
      id,
      status: STATUS[n.status ?? ''] ?? 'unknown',
      addresses: list(n.assignedAddresses),
    };
    if (n.name) net.name = n.name;
    if (n.type) net.type = n.type;
    if (n.portDeviceName) net.device = n.portDeviceName;
    return [net];
  });
}

/** `zerotier-cli -j info`. */
export function parseInfo(raw: unknown): Pick<ZerotierStatus, 'nodeId' | 'online' | 'version'> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { address?: string; online?: boolean; version?: string };
  return {
    ...(typeof r.address === 'string' && /^[0-9a-f]{10}$/i.test(r.address) ? { nodeId: r.address.toLowerCase() } : {}),
    ...(typeof r.online === 'boolean' ? { online: r.online } : {}),
    ...(typeof r.version === 'string' ? { version: r.version } : {}),
  };
}

/** The daemon's networks, then those only in the config (not joined yet). */
export function mergeNetworks(config: ZerotierConfig, live: Omit<ZerotierNetwork, 'configured'>[]): ZerotierNetwork[] {
  const configured = new Set(config.networks.map((n) => n.id));
  const out: ZerotierNetwork[] = live.map((n) => ({ ...n, configured: configured.has(n.id) }));
  for (const { id } of config.networks) {
    if (!out.some((n) => n.id === id)) out.push({ id, status: 'pending', addresses: [], configured: true });
  }
  return out;
}

async function readConfig(conn: RouterConnection) {
  const r = await conn.call<{ values?: Record<string, UciSection> }>('uci', 'get', { config: CONFIG });
  return parseZerotierConfig(r.values ?? {});
}

export async function getZerotier(conn: RouterConnection): Promise<ZerotierStatus> {
  const [config, daemon] = await Promise.all([readConfig(conn), daemonState(conn, ZEROTIER_SERVICE, DAEMON)]);
  let live: Omit<ZerotierNetwork, 'configured'>[] = [];
  let info: ReturnType<typeof parseInfo> = {};
  if (daemon.running !== false) {
    const [i, n] = await Promise.all([
      exec(conn, ZEROTIER_CLI, ['-j', 'info']),
      exec(conn, ZEROTIER_CLI, ['-j', 'listnetworks']),
    ]);
    info = i.code === 0 ? parseInfo(parseJson(i.stdout)) : {};
    live = n.code === 0 ? parseNetworks(parseJson(n.stdout)) : [];
  }
  return { enabled: config.enabled, ...daemon, ...info, networks: mergeNetworks(config, live) };
}

/** uci changes for the main switch; creates the `global` section on a config without one. */
export function enableChanges(config: ZerotierConfig, on: boolean): UbusCall[] {
  const enabled = on ? '1' : '0';
  return config.main ? [uci.set(CONFIG, config.main, { enabled })] : [uci.add(CONFIG, 'zerotier', { enabled }, 'global')];
}

/** uci changes that add a network (nothing when it is already there). */
export function joinChanges(config: ZerotierConfig, rawId: string): UbusCall[] {
  const id = requireNetworkId(rawId);
  if (config.networks.some((n) => n.id === id)) return [];
  if (config.legacy) {
    const section = config.main!;
    const ids = config.networks.filter((n) => n.section === section).map((n) => n.id);
    return [uci.set(CONFIG, section, { join: [...ids, id] })];
  }
  return [uci.add(CONFIG, 'network', { id, allow_managed: '1' }, `net_${id}`)];
}

/** uci changes that remove a network. */
export function leaveChanges(config: ZerotierConfig, rawId: string): UbusCall[] {
  const id = requireNetworkId(rawId);
  if (config.legacy) {
    const sections = [...new Set(config.networks.filter((n) => n.id === id).map((n) => n.section))];
    return sections.map((section) =>
      uci.set(CONFIG, section, {
        join: config.networks.filter((n) => n.section === section && n.id !== id).map((n) => n.id),
      }),
    );
  }
  return config.networks.filter((n) => n.id === id).map((n) => uci.del(CONFIG, n.section));
}

/**
 * Saved without the apply-and-confirm rollback: the zerotier config never carries the app's own path to the
 * router through rpcd's reload (the service is restarted right after, which a rollback would not undo).
 */
async function commit(conn: RouterConnection, changes: UbusCall[]) {
  if (changes.length) await stageAndApply(conn, changes, { mode: 'direct' });
}

export async function setZerotierEnabled(conn: RouterConnection, on: boolean): Promise<void> {
  await commit(conn, enableChanges(await readConfig(conn), on));
  if (on) {
    await serviceAction(conn, ZEROTIER_SERVICE, 'enable');
    await serviceAction(conn, ZEROTIER_SERVICE, 'restart');
  } else {
    await serviceAction(conn, ZEROTIER_SERVICE, 'stop');
    await serviceAction(conn, ZEROTIER_SERVICE, 'disable');
  }
}

/**
 * Saves the network in uci (joined at every start) and joins it now. With the service off the network
 * waits in the config for the next start.
 */
export async function joinZerotier(conn: RouterConnection, rawId: string): Promise<void> {
  const id = requireNetworkId(rawId);
  const config = await readConfig(conn);
  await commit(conn, joinChanges(config, id));
  if (!config.enabled) return;
  const r = await exec(conn, ZEROTIER_CLI, ['join', id]);
  if (r.code !== 0) await serviceAction(conn, ZEROTIER_SERVICE, 'restart');
}

/** Removes the network from uci and leaves it now (also when it was joined by hand). */
export async function leaveZerotier(conn: RouterConnection, rawId: string): Promise<void> {
  const id = requireNetworkId(rawId);
  const config = await readConfig(conn);
  await commit(conn, leaveChanges(config, id));
  const r = await exec(conn, ZEROTIER_CLI, ['leave', id]);
  if (r.code !== 0 && config.enabled) await serviceAction(conn, ZEROTIER_SERVICE, 'restart');
}
