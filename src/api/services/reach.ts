import type { NslookupResult, PingSummary } from '@/features/diagnostics/tools';
import { normalizeMac } from '@/utils/mac';
import { isIPv4, prefixContains } from '@/utils/net';
import { activeWindow, ALL_DAYS, type Weekday } from '@/utils/weekly';

import type { RouterConnection } from '../connection/types';
import { uci, type UciSection } from '../uci';
import { ActionError } from './action-error';
import type { AgentInfo } from './agent';
import { agentDnsLog, agentQuotas, type DnsRecord, type QuotaState, type QuotaUsage } from './agent-control';
import { getRules, WEEKDAYS, type LimitRule } from './agent-rules';
import { getClients, type Client } from './clients';
import { getConnections, getDeviceConntrack, type RawConntrack } from './conntrack';
import { httpProbe, runTool, type HttpProbe } from './diag';
import { parseMacFilters, type MacFilter } from './macfilter';
import { getInterfaces, pickWan } from './network';
import { activePeriod, parseSchedules } from './parental';
import { PROXY_SERVICES, type ProxyConnection, type ProxyGroup, type ProxyPlugin } from './proxy';

/**
 * Site access check (design D): why can this device not open that site? Collects read-only facts from
 * near to far — the device itself, DNS, its connections, the proxy and the router's own access — for the
 * pure judgement in features/diagnostics/reach.ts. Nothing here changes the router.
 */

/** Domain names as the design accepts them (case-insensitive, at least two labels). */
export const REACH_HOST = /^[a-z0-9_][a-z0-9_-]{0,62}(\.[a-z0-9_][a-z0-9_-]{0,62})+$/i;
/** Answers ad filters give for a blocked name. */
export const BLOCKED_ANSWERS: readonly string[] = ['0.0.0.0', '::'];
/** How far back the plugin's DNS log is searched. */
export const DNS_WINDOW_SEC = 30 * 60;
const DNS_LIMIT = 50;
/** Pings the router sends to the site. */
export const REACH_PING_COUNT = 3;
const MAX_TARGETS = 16;

/** The host of a typed name or a pasted link, lower case; null when it is no domain name. */
export function normalizeReachHost(input: string): string | null {
  let s = input.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#]/)[0];
  s = s.slice(s.lastIndexOf('@') + 1);
  s = s.replace(/:\d+$/, '').replace(/\.$/, '');
  if (s.length > 253 || !REACH_HOST.test(s)) return null;
  // A numeric last label is an IPv4 address, not a name.
  return /^\d+$/.test(s.slice(s.lastIndexOf('.') + 1)) ? null : s;
}

/** Clash / mihomo hand out FakeIP addresses from 198.18.0.0/15. */
export const isFakeIp = (ip: string) => prefixContains('198.18.0.0/15', ip);

export const matchesHost = (name: string, host: string) => {
  const n = name.toLowerCase();
  return n === host || n.endsWith(`.${host}`);
};

/** The router's local weekday (0 = Sunday) and minute of the day. */
export interface Clock {
  weekday: number;
  minute: number;
}

/** `system info`'s localtime is local seconds: read with UTC getters (as devices/schedule.tsx does). */
export function clockOf(localtime: number | undefined): Clock | null {
  if (!localtime) return null;
  const d = new Date(localtime * 1000);
  return { weekday: d.getUTCDay(), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** Whether the plugin applies this speed limit now; a timed rule with an unknown clock counts as off. */
export function limitActive(r: LimitRule, clock: Clock | null): boolean {
  if (!r.enabled || (!r.download && !r.upload)) return false;
  const days: Weekday[] = r.weekdays.length
    ? r.weekdays.map((d) => ((WEEKDAYS.indexOf(d) + 1) % 7) as Weekday)
    : [...ALL_DAYS];
  if (!r.start || !r.stop) return clock ? days.includes(clock.weekday as Weekday) : !r.weekdays.length;
  return !!clock && !!activeWindow([{ days, from: r.start, to: r.stop }], clock.weekday, clock.minute);
}

/** The node that carries the traffic: from the first selectable group, through groups chosen in groups. */
export function leafNode(groups: ProxyGroup[]): { node?: string; delayMs?: number | null } {
  let group = groups.find((g) => g.selectable) ?? groups[0];
  const seen = new Set<string>();
  while (group?.now && !seen.has(group.name)) {
    seen.add(group.name);
    const now = group.now;
    const next = groups.find((g) => g.name === now);
    if (!next) {
      const node = group.nodes.find((n) => n.id === now);
      return { node: node?.name ?? now, delayMs: node?.delayMs };
    }
    group = next;
  }
  return {};
}

// ---- facts ----

/** What the check reads of the plugin's status: the rest changes on every refresh. */
export type ReachAgent = Pick<AgentInfo, 'modules' | 'capabilities' | 'dnsEnabled'>;

export interface ReachInput {
  mac: string;
  /** As typed or pasted; normalized here. */
  host: string;
  /** The plugin when it runs (getAgentStatus "ok"), else null. */
  agent: ReachAgent | null;
  /** Proxy plugins found on the router (detectedPlugins). */
  proxies: ProxyPlugin[];
  /** ms; tests pin it. */
  now?: () => number;
}

export interface ReachDeviceFacts {
  online: boolean;
  /** RouteLink's "Block Internet" firewall rule. */
  paused: boolean;
  /** SSIDs whose MAC filter keeps it out (gateway only; empty for wired devices). */
  macFiltered: string[];
  /** The parental-control period blocking now, or null. */
  parental: { from: string; to: string } | null;
  quota?: { state: QuotaState; action: 'block' | 'limit'; pct: number };
  /** kbit/s of the speed limit applying now, 0 = no limit. */
  limit?: { download: number; upload: number };
}

export interface ReachDnsFacts {
  /** The plugin's DNS log was searched (plugin with DNS logging on). */
  logged: boolean;
  /** This device's lookups of the name (or its subdomains) in the window, newest first. */
  device: DnsRecord[];
  /** Other devices' lookups; only searched when this device has none. */
  others: DnsRecord[];
  /** nslookup on the router; null when it could not run. */
  router: NslookupResult | null;
}

export interface ReachConn {
  protocol: string;
  dst: string;
  dport?: number;
  state?: string;
  /** Something came back; undefined when the table cannot tell (LuCI's list). */
  replied?: boolean;
  /** Both directions. */
  bytes?: number;
  replyBytes?: number;
}

export interface ReachConnFacts {
  /** IPv4 addresses step 2 resolved: what the connections are matched against. */
  targets: string[];
  /** 'raw': nf_conntrack (replies known); 'luci': getConntrackList (totals only); null: not read. */
  source: 'raw' | 'luci' | null;
  list: ReachConn[];
}

export interface ReachProxyFacts {
  plugin: ProxyPlugin;
  /** undefined when the process list cannot be read. */
  running?: boolean;
  node?: string;
  /** Last measured delay of the node; null: it timed out. */
  delayMs?: number | null;
  operationMode?: string;
  /** OpenClash: the core's connections to the host (all devices). */
  matches: ProxyConnection[];
}

export interface ReachEgressFacts {
  /** undefined when no WAN interface was found (an access point, or an unreadable list). */
  wanUp?: boolean;
  ping: PingSummary | null;
  http: HttpProbe;
}

export interface ReachFacts {
  host: string;
  mac: string;
  deviceName: string;
  deviceIp?: string;
  /** Names of the other devices in the DNS evidence, by MAC. */
  names: Record<string, string>;
  device: ReachDeviceFacts;
  dns: ReachDnsFacts;
  connections: ReachConnFacts;
  /** Only the plugins switched on. */
  proxies: ReachProxyFacts[];
  egress: ReachEgressFacts;
}

const macOf = (mac: string) => normalizeMac(mac) ?? mac.toUpperCase();
const NO_CONFIG: Record<string, UciSection> = {};

/**
 * SSIDs whose MAC filter keeps the device out. A deny entry always counts; an allow list only for the SSID
 * the device is on, or, when that is unknown (an offline device), when every access point blocks it.
 * Switched-off access points do not count; an SSID on two bands is named once.
 */
export function macFilteredOf(all: MacFilter[], mac: string, ssid: string | undefined): string[] {
  const filters = all.filter((f) => !f.disabled);
  const denied = (f: MacFilter) => f.mode === 'deny' && f.macs.includes(mac);
  const excluded = (f: MacFilter) => f.mode === 'allow' && !f.macs.includes(mac);
  const noWay = !ssid && filters.length > 0 && filters.every((f) => denied(f) || excluded(f));
  const kept = filters.filter((f) => denied(f) || (excluded(f) && (ssid ? f.ssid === ssid : noWay)));
  return [...new Set(kept.map((f) => f.ssid))];
}

async function deviceFacts(
  conn: RouterConnection,
  client: Client,
  agent: ReachAgent | null,
): Promise<ReachDeviceFacts> {
  const on = (module: string) => !!agent?.modules.includes(module);
  const [wireless, firewall, clock, quotas, limits] = await Promise.all([
    client.connection === 'wired' ? NO_CONFIG : uci.get(conn, 'wireless').catch(() => NO_CONFIG),
    uci.get(conn, 'firewall').catch(() => NO_CONFIG),
    conn
      .call<{ localtime?: number }>('system', 'info')
      .then((i) => clockOf(i.localtime))
      .catch(() => null),
    on('quotas') ? agentQuotas(conn).catch((): QuotaUsage[] => []) : ([] as QuotaUsage[]),
    on('limits')
      ? getRules(conn)
          .then((r) => r.limits)
          .catch((): LimitRule[] => [])
      : ([] as LimitRule[]),
  ]);
  const mac = macOf(client.mac);
  const schedule = parseSchedules(firewall).get(mac);
  const period = schedule?.enabled && clock ? activePeriod(schedule.periods, clock.weekday, clock.minute) : null;
  const quota = quotas.find((q) => macOf(q.mac) === mac);
  const limit = limits.find((l) => macOf(l.mac) === mac && limitActive(l, clock));
  return {
    online: client.online,
    paused: client.isBlocked,
    macFiltered: macFilteredOf(parseMacFilters(wireless), mac, client.wifi?.ssid),
    parental: period ? { from: period.from, to: period.to } : null,
    ...(quota ? { quota: { state: quota.state, action: quota.action, pct: quota.pct } } : {}),
    ...(limit ? { limit: { download: limit.download, upload: limit.upload } } : {}),
  };
}

async function dnsFacts(
  conn: RouterConnection,
  mac: string,
  host: string,
  agent: ReachAgent | null,
  nowSec: number,
): Promise<ReachDnsFacts> {
  const logged = !!agent && agent.capabilities.includes('dns') && agent.dnsEnabled;
  const lookup = runTool(conn, 'nslookup', host)
    .then((r) => (r.tool === 'nslookup' ? r.summary : null))
    .catch(() => null);
  const range = { start: nowSec - DNS_WINDOW_SEC, end: nowSec + 1, q: host, limit: DNS_LIMIT };
  const search = (q: Parameters<typeof agentDnsLog>[1]) =>
    agentDnsLog(conn, q)
      .then((r) => r.records.filter((x) => matchesHost(x.name, host)))
      .catch((): DnsRecord[] => []);
  const device = logged ? await search({ ...range, mac }) : [];
  const others = logged && !device.length ? (await search(range)).filter((r) => r.mac !== mac) : [];
  return { logged, device, others, router: await lookup };
}

/** What the device would connect to: its own answers when it looked the name up, else the router's. */
export function targetsOf(dns: ReachDnsFacts): string[] {
  const answers = dns.device.length
    ? dns.device.flatMap((r) => r.answers)
    : (dns.router?.answers ?? []).flatMap((a) => (a.address ? [a.address] : []));
  return [...new Set(answers.filter((a) => isIPv4(a) && !BLOCKED_ANSWERS.includes(a)))].slice(0, MAX_TARGETS);
}

const toReachConn = (c: RawConntrack): ReachConn => ({
  protocol: c.protocol,
  dst: c.dst,
  dport: c.dport,
  state: c.state,
  replied: !c.unreplied && (c.replyBytes === undefined || c.replyBytes > 0),
  bytes: c.origBytes === undefined && c.replyBytes === undefined ? undefined : (c.origBytes ?? 0) + (c.replyBytes ?? 0),
  replyBytes: c.replyBytes,
});

async function connectionFacts(conn: RouterConnection, ip: string | undefined, targets: string[]): Promise<ReachConnFacts> {
  const facts: ReachConnFacts = { targets, source: null, list: [] };
  if (!ip || !targets.length) return facts;
  const wanted = (src: string, dst: string) => src === ip && targets.includes(dst);
  const raw = await getDeviceConntrack(conn, ip);
  if (raw) return { ...facts, source: 'raw', list: raw.filter((c) => wanted(c.src, c.dst)).map(toReachConn) };
  const luci = await getConnections(conn).catch(() => null);
  if (!luci) return facts;
  return {
    ...facts,
    source: 'luci',
    list: luci
      .filter((c) => wanted(c.src, c.dst))
      .map((c) => ({ protocol: c.protocol, dst: c.dst, dport: c.dport, bytes: c.bytes })),
  };
}

async function proxyFacts(conn: RouterConnection, host: string, plugins: ProxyPlugin[]): Promise<ReachProxyFacts[]> {
  const all = await Promise.all(
    plugins.map(async (plugin): Promise<ReachProxyFacts | null> => {
      const service = PROXY_SERVICES[plugin];
      const status = await service.getStatus(conn).catch(() => null);
      if (!status?.enabled) return null;
      const up = status.running !== false;
      const [nodes, matches] = await Promise.all([
        up ? service.listNodes(conn).catch(() => null) : null,
        up && service.connectionsFor ? service.connectionsFor(conn, host).catch((): ProxyConnection[] => []) : [],
      ]);
      const leaf = nodes ? leafNode(nodes.groups) : {};
      return {
        plugin,
        running: status.running,
        node: leaf.node ?? status.node,
        delayMs: leaf.delayMs,
        operationMode: status.operationMode,
        matches,
      };
    }),
  );
  return all.filter((p): p is ReachProxyFacts => p !== null);
}

async function egressFacts(conn: RouterConnection, host: string): Promise<ReachEgressFacts> {
  const [wanUp, ping, http] = await Promise.all([
    getInterfaces(conn)
      .then((ifs) => {
        const w = pickWan(ifs);
        return w ? w.up && w.ipv4.length + w.ipv6.length > 0 : undefined;
      })
      .catch(() => undefined),
    runTool(conn, 'ping', host, { count: REACH_PING_COUNT })
      .then((r) => (r.tool === 'ping' ? r.summary : null))
      .catch(() => null),
    httpProbe(conn, host).catch((): HttpProbe => ({ ran: false })),
  ]);
  return { ...(wanUp === undefined ? {} : { wanUp }), ping, http };
}

/** Everything the five steps need; the connections step waits for the addresses DNS gave. */
export async function collectReach(conn: RouterConnection, input: ReachInput): Promise<ReachFacts> {
  const host = normalizeReachHost(input.host);
  if (!host) throw new ActionError('target-invalid');
  const mac = macOf(input.mac);
  const clients = await getClients(conn);
  const client = clients.find((c) => macOf(c.mac) === mac);
  if (!client) throw new ActionError('device-unknown');
  const nowSec = Math.floor((input.now ?? Date.now)() / 1000);
  // The connections only wait for DNS, so they run alongside the slow proxy and egress probes.
  const [device, { dns, connections }, proxies, egress] = await Promise.all([
    deviceFacts(conn, client, input.agent),
    dnsFacts(conn, mac, host, input.agent, nowSec).then(async (d) => ({
      dns: d,
      connections: await connectionFacts(conn, client.ipv4, targetsOf(d)),
    })),
    proxyFacts(conn, host, input.proxies),
    egressFacts(conn, host),
  ]);
  const names: Record<string, string> = {};
  for (const r of dns.others) names[r.mac] = clients.find((c) => macOf(c.mac) === r.mac)?.name ?? r.mac;
  return {
    host,
    mac,
    deviceName: client.name,
    deviceIp: client.ipv4,
    names,
    device,
    dns,
    connections,
    proxies,
    egress,
  };
}
