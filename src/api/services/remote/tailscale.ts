import { parsePrefix } from '@/utils/net';

import type { RouterConnection } from '../../connection/types';
import { ActionError } from '../action-error';
import { getInterfaces, type NetInterface } from '../network';
import { serviceAction } from '../services';
import { daemonState, exec, parseJson, run, type DaemonState } from './common';

/**
 * Tailscale (OpenWrt package `tailscale`): `tailscaled` runs from /etc/init.d/tailscale; the node's settings
 * live in tailscaled's own state file, not in uci (the package's /etc/config/tailscale only holds the
 * daemon's port, state file and firewall mode). So the app reads `tailscale status --json` and
 * `tailscale debug prefs`, and changes routes with `tailscale set`, which only touches the flags it is given.
 */

export const TAILSCALE = '/usr/sbin/tailscale';
export const TAILSCALE_SERVICE = 'tailscale';
const DAEMON = /(^|\/)tailscaled(\s|$)/;
/** How long `tailscale login` / `up` wait for the backend before handing back (the URL comes first). */
const LOGIN_WAIT = '10s';
const EXIT_ROUTES = ['0.0.0.0/0', '::/0'];

export type TailscaleState =
  /** tailscaled is not running. */
  | 'daemon-stopped'
  | 'needs-login'
  /** Logged in, waiting for an admin to approve the device. */
  | 'needs-approval'
  | 'starting'
  | 'running'
  /** `tailscale down`: logged in but disconnected. */
  | 'off'
  | 'unknown';

export interface TailscalePeer {
  id: string;
  name: string;
  dnsName?: string;
  ips: string[];
  os?: string;
  online: boolean;
  /** This router currently sends its traffic through the peer. */
  exitNode: boolean;
  /** The peer offers itself as an exit node. */
  exitNodeOption: boolean;
  /** ISO time; absent when never seen or the peer is online. */
  lastSeen?: string;
  /** DERP region when relayed. */
  relay?: string;
}

export interface TailscaleStatus extends DaemonState {
  state: TailscaleState;
  version?: string;
  /** Present while a login is pending: the URL to open. */
  authUrl?: string;
  tailnet?: string;
  hostName?: string;
  dnsName?: string;
  ips: string[];
  peers: TailscalePeer[];
  /** Subnet routes the router advertises (exit-node routes excluded); undefined when prefs can't be read. */
  advertiseRoutes?: string[];
  /** The router offers itself as an exit node; undefined when prefs can't be read. */
  advertiseExitNode?: boolean;
  /** Routes the admin approved (served by this node). */
  approvedRoutes: string[];
  /** tailscaled's health warnings. */
  health: string[];
}

interface RawPeer {
  ID?: string;
  PublicKey?: string;
  HostName?: string;
  DNSName?: string;
  OS?: string;
  TailscaleIPs?: string[];
  Online?: boolean;
  ExitNode?: boolean;
  ExitNodeOption?: boolean;
  LastSeen?: string;
  Relay?: string;
  PrimaryRoutes?: string[];
}

interface RawStatus {
  Version?: string;
  BackendState?: string;
  AuthURL?: string;
  TailscaleIPs?: string[];
  Self?: RawPeer;
  Peer?: Record<string, RawPeer>;
  CurrentTailnet?: { Name?: string } | null;
  Health?: string[] | null;
}

const BACKEND: Record<string, TailscaleState> = {
  Running: 'running',
  NeedsLogin: 'needs-login',
  NeedsMachineAuth: 'needs-approval',
  Starting: 'starting',
  Stopped: 'off',
  NoState: 'starting',
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
/** DNS names end in a dot; Go's zero time means "never". */
const dnsName = (v: unknown) => text(v)?.replace(/\.$/, '');
const seen = (v: unknown) => {
  const s = text(v);
  return s && !s.startsWith('0001-01-01') ? s : undefined;
};

function parsePeer(key: string, p: RawPeer): TailscalePeer {
  const dns = dnsName(p.DNSName);
  const name = text(p.HostName) ?? dns?.split('.')[0] ?? key.slice(0, 12);
  const peer: TailscalePeer = {
    id: text(p.ID) ?? key,
    name,
    ips: strings(p.TailscaleIPs),
    online: p.Online === true,
    exitNode: p.ExitNode === true,
    exitNodeOption: p.ExitNodeOption === true,
  };
  if (dns) peer.dnsName = dns;
  if (text(p.OS)) peer.os = text(p.OS);
  const lastSeen = seen(p.LastSeen);
  if (lastSeen && !peer.online) peer.lastSeen = lastSeen;
  if (text(p.Relay)) peer.relay = text(p.Relay);
  return peer;
}

/** Online peers first, then by name. */
const byPresence = (a: TailscalePeer, b: TailscalePeer) =>
  Number(b.online) - Number(a.online) || a.name.localeCompare(b.name);

/** `tailscale status --json`. */
export function parseTailscaleStatus(raw: unknown): Omit<TailscaleStatus, keyof DaemonState> {
  const s = (raw && typeof raw === 'object' ? raw : {}) as RawStatus;
  const self = s.Self ?? {};
  const out: Omit<TailscaleStatus, keyof DaemonState> = {
    state: BACKEND[s.BackendState ?? ''] ?? 'unknown',
    ips: strings(s.TailscaleIPs).length ? strings(s.TailscaleIPs) : strings(self.TailscaleIPs),
    peers: Object.entries(s.Peer ?? {})
      .map(([key, p]) => parsePeer(key, p))
      .sort(byPresence),
    approvedRoutes: strings(self.PrimaryRoutes),
    health: strings(s.Health),
  };
  if (text(s.Version)) out.version = text(s.Version)!.split('-')[0];
  if (text(s.AuthURL)) out.authUrl = text(s.AuthURL);
  if (text(s.CurrentTailnet?.Name)) out.tailnet = text(s.CurrentTailnet?.Name);
  if (text(self.HostName)) out.hostName = text(self.HostName);
  const dns = dnsName(self.DNSName);
  if (dns) out.dnsName = dns;
  return out;
}

/** `tailscale debug prefs`: the routes the node advertises, split into subnet routes and the exit node. */
export function parsePrefs(raw: unknown): { advertiseRoutes: string[]; advertiseExitNode: boolean } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const routes = strings((raw as { AdvertiseRoutes?: unknown }).AdvertiseRoutes);
  return {
    advertiseRoutes: routes.filter((r) => !EXIT_ROUTES.includes(r)),
    advertiseExitNode: EXIT_ROUTES.every((r) => routes.includes(r)),
  };
}

/** The first https URL in the CLI's output ("To authenticate, visit:\n\n\thttps://login.tailscale.com/a/…"). */
export function findAuthUrl(output: string): string | undefined {
  return /https:\/\/[^\s"'<>]+/.exec(output)?.[0];
}

/**
 * A subnet route as `tailscale set` accepts it: an IPv4/IPv6 prefix with an explicit length and no host bits
 * set (tailscale rejects 192.168.1.1/24), and not a default route (that is the exit-node switch).
 */
export function isSubnetRoute(route: string): boolean {
  const p = parsePrefix(route);
  return !!p && route.includes('/') && p.address === p.network && p.prefix > 0 && !EXIT_ROUTES.includes(route);
}

/** The LAN's IPv4 subnets ("lan" interface), host bits cleared: what "advertise the LAN" means. */
export function lanSubnets(interfaces: NetInterface[]): string[] {
  const lan = interfaces.find((i) => i.name === 'lan');
  const out: string[] = [];
  for (const a of lan?.ipv4 ?? []) {
    const p = parsePrefix(`${a.address}/${a.mask}`);
    const route = p ? `${p.network}/${p.prefix}` : undefined;
    if (route && isSubnetRoute(route) && !out.includes(route)) out.push(route);
  }
  return out;
}

/** The advertised routes with the LAN's subnets added or removed; other routes stay as they are. */
export function withLanRoutes(current: string[], lan: string[], on: boolean): string[] {
  const others = current.filter((r) => !lan.includes(r));
  return on ? [...others, ...lan] : others;
}

/** The flags that keep the current advertisements (so `up` / `login` do not refuse to drop them). */
export function advertiseArgs(routes: string[], exitNode: boolean): string[] {
  const bad = routes.find((r) => !isSubnetRoute(r));
  if (bad !== undefined) throw new ActionError('remote-route', bad);
  return [`--advertise-routes=${routes.join(',')}`, `--advertise-exit-node=${exitNode ? 'true' : 'false'}`];
}

const DAEMON_DOWN = /doesn't appear to be running|failed to connect|connection refused|no such file/i;

export async function getTailscale(conn: RouterConnection): Promise<TailscaleStatus> {
  const [daemon, status, prefs] = await Promise.all([
    daemonState(conn, TAILSCALE_SERVICE, DAEMON),
    exec(conn, TAILSCALE, ['status', '--json']),
    exec(conn, TAILSCALE, ['debug', 'prefs']).catch(() => undefined),
  ]);
  const raw = parseJson<RawStatus>(status.stdout);
  if (!raw) {
    // `status` exits 1 without JSON when tailscaled is down.
    const down = daemon.running === false || DAEMON_DOWN.test(status.stderr);
    return { ...daemon, ...(down ? { running: false } : {}), state: down ? 'daemon-stopped' : 'unknown', ips: [], peers: [], approvedRoutes: [], health: [] };
  }
  const parsed = parsePrefs(prefs && prefs.code === 0 ? parseJson(prefs.stdout) : undefined);
  return { ...daemon, running: true, ...parseTailscaleStatus(raw), ...(parsed ?? {}) };
}

/** Starts or stops tailscaled now (the boot setting is separate). */
export async function setTailscaleRunning(conn: RouterConnection, on: boolean): Promise<void> {
  await serviceAction(conn, TAILSCALE_SERVICE, on ? 'restart' : 'stop');
}

/** Whether tailscaled starts at boot. */
export async function setTailscaleAutostart(conn: RouterConnection, on: boolean): Promise<void> {
  await serviceAction(conn, TAILSCALE_SERVICE, on ? 'enable' : 'disable');
}

/** Subnet routes and the exit node in one `tailscale set` (no restart needed: tailscaled applies it live). */
export async function setTailscaleRoutes(conn: RouterConnection, routes: string[], exitNode: boolean): Promise<void> {
  await run(conn, TAILSCALE, ['set', ...advertiseArgs(routes, exitNode)]);
}

/** Advertises or withdraws the LAN subnets, keeping the other routes and the exit node as they are. */
export async function setTailscaleLan(conn: RouterConnection, current: TailscaleStatus, on: boolean): Promise<void> {
  const lan = lanSubnets(await getInterfaces(conn));
  if (!lan.length) throw new ActionError('remote-no-lan');
  await setTailscaleRoutes(conn, withLanRoutes(current.advertiseRoutes ?? [], lan, on), !!current.advertiseExitNode);
}

/**
 * Starts the login (or reconnects after `tailscale down`) and returns the login URL if one is needed.
 * The CLI waits at most LOGIN_WAIT for the backend: the URL is printed long before, the login itself carries
 * on in tailscaled after the CLI exits, and status --json keeps showing the URL until it completes.
 */
export async function tailscaleConnect(conn: RouterConnection, current: TailscaleStatus): Promise<string | undefined> {
  const verb = current.state === 'off' ? 'up' : 'login';
  const keep = advertiseArgs(current.advertiseRoutes ?? [], !!current.advertiseExitNode);
  const r = await exec(conn, TAILSCALE, [verb, ...keep, `--timeout=${LOGIN_WAIT}`], 25_000);
  const url = findAuthUrl(`${r.stdout}\n${r.stderr}`);
  if (url) return url;
  const after = parseJson<RawStatus>((await exec(conn, TAILSCALE, ['status', '--json'])).stdout);
  const pending = text(after?.AuthURL);
  if (pending) return pending;
  if (after?.BackendState === 'Running') return undefined;
  if (r.code !== 0) throw new ActionError('remote-command', (r.stderr || r.stdout).trim() || `exit ${r.code}`);
  return undefined;
}
