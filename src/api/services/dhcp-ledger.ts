import { normalizeMac } from '@/utils/mac';
import { intToIp, ipToInt, isIPv4 } from '@/utils/net';

import type { RouterConnection } from '../connection/types';
import type { UciSection } from '../uci';
import type { UbusResult } from '../ubus/types';
import { parseNeighbors, type Neighbor } from './clients';
import { sectionIpv4 } from './interfaces-config';

export type LedgerSource = 'static' | 'lease' | 'neighbor';

/** One address/MAC pair known on a LAN. */
export interface LedgerEntry {
  ip: string;
  mac: string;
  hostname?: string;
  /** Where the pair was seen, in this order: static assignment, DHCP lease, neighbour table. */
  sources: LedgerSource[];
  /** Seconds left on the lease; null for a lease without expiry; absent without a lease. */
  leaseSec?: number | null;
  /** uci dhcp `host` section of a static assignment. */
  hostSection?: string;
  /** Inside the dynamic range (false in a pool that hands out static addresses only). */
  inPool: boolean;
}

export type LedgerIssueKind =
  /** danger: another MAC holds the reserved address (lease or neighbour table). */
  | 'static-taken'
  /** danger: two static assignments share the address. */
  | 'static-duplicate'
  /** danger: the address is in no LAN subnet with DHCP. */
  | 'static-outside'
  /** danger: the subnet's network or broadcast address, or the router's own. */
  | 'static-reserved'
  /** info: inside the dynamic range; dnsmasq leases it to nobody else. */
  | 'static-in-pool';

export interface LedgerIssue {
  kind: LedgerIssueKind;
  level: 'danger' | 'info';
  ip: string;
  /** MAC of the static assignment the issue is about. */
  mac: string;
  /** The other side: who holds the address (static-taken) or the other assignment's MACs (static-duplicate). */
  others: string[];
  /** static-taken: how the other MAC holds the address. */
  via?: 'lease' | 'neighbor';
}

/** A dhcp `host` section with an address: all its MACs belong to one device. */
export interface StaticAssignment {
  section: string;
  macs: string[];
  ip: string;
  name?: string;
}

export interface LedgerPool {
  /** uci network interface, e.g. "lan". */
  iface: string;
  /** uci dhcp section. */
  section: string;
  routerIp: string;
  prefix: number;
  /** "192.168.1.0/24" */
  subnet: string;
  first: string;
  last: string;
  size: number;
  leasetime: string;
  /** False for dynamicdhcp '0': only static assignments are served. */
  dynamic: boolean;
  /** Addresses in the range held by an active lease that is not the holder's static assignment. */
  used: number;
  /** used / size, 0..1; undefined when the pool hands out nothing dynamically. */
  usage?: number;
  /** Every known address in the subnet, sorted by address. */
  entries: LedgerEntry[];
  issues: LedgerIssue[];
}

export interface Ledger {
  pools: LedgerPool[];
  /** Static assignments outside every DHCP subnet: shown with every pool. */
  unplaced: LedgerIssue[];
  /** False when `ip neigh` could not be read: addresses used without a lease are unknown. */
  neighborsChecked: boolean;
  statics: StaticAssignment[];
}

/** `luci-rpc getDHCPLeases` entry; `expires` is seconds left, false for a lease without expiry. */
export interface RawLease {
  macaddr: string;
  ipaddr: string;
  hostname?: string;
  expires?: number | boolean;
}

export interface LedgerInputs {
  network: Record<string, UciSection>;
  dhcp: Record<string, UciSection>;
  leases: RawLease[];
  hints: Record<string, { name?: string }>;
  /** undefined when the neighbour table is unavailable. */
  neighbors?: Neighbor[];
}

/** Neighbour states that mean nobody answered for the address. */
const GONE = new Set(['FAILED', 'INCOMPLETE']);

const listOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s+/) : []).filter(
    (s): s is string => typeof s === 'string' && !!s,
  );
const maskOf = (prefix: number) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);
const shortName = (name: unknown) =>
  typeof name === 'string' && name && name !== '*' ? name.split('.')[0] || undefined : undefined;
const unique = (list: string[]) => [...new Set(list)];

interface Range {
  network: number;
  broadcast: number;
  router: number;
  first: number;
  last: number;
}

function rangeOf(p: LedgerPool): Range {
  const mask = maskOf(p.prefix);
  const network = (ipToInt(p.routerIp) & mask) >>> 0;
  return {
    network,
    broadcast: (network | ~mask) >>> 0,
    router: ipToInt(p.routerIp),
    first: ipToInt(p.first),
    last: ipToInt(p.last),
  };
}

const inSubnet = (r: Range, n: number) => n >= r.network && n <= r.broadcast;
const inRange = (p: LedgerPool, r: Range, n: number) => p.dynamic && n >= r.first && n <= r.last;

/** DHCP pools of interfaces with a static IPv4 address; `ignore '1'` sections are off. */
function parsePools(network: Record<string, UciSection>, dhcp: Record<string, UciSection>): LedgerPool[] {
  const pools: LedgerPool[] = [];
  for (const s of Object.values(dhcp)) {
    if (s['.type'] !== 'dhcp' || s.ignore === '1' || typeof s.interface !== 'string') continue;
    const ifSection = network[s.interface];
    const addr = ifSection?.['.type'] === 'interface' ? sectionIpv4(ifSection) : undefined;
    if (!addr || addr.prefix > 30) continue;
    const mask = maskOf(addr.prefix);
    const net = (ipToInt(addr.ipaddr) & mask) >>> 0;
    const broadcast = (net | ~mask) >>> 0;
    const start = Number(s.start ?? 100) || 100;
    const limit = Number(s.limit ?? 150) || 150;
    // As OpenWrt's ipcalc.sh: start counts from the network address, the end stays below the broadcast.
    const first = net + Math.min(start, broadcast - net);
    const last = Math.min(first + limit - 1, broadcast - 1);
    pools.push({
      iface: s.interface,
      section: s['.name'],
      routerIp: addr.ipaddr,
      prefix: addr.prefix,
      subnet: `${intToIp(net)}/${addr.prefix}`,
      first: intToIp(first),
      last: intToIp(last),
      size: Math.max(0, last - first + 1),
      leasetime: String(s.leasetime ?? '12h'),
      dynamic: s.dynamicdhcp !== '0',
      used: 0,
      usage: undefined,
      entries: [],
      issues: [],
    });
  }
  return pools;
}

function parseStatics(dhcp: Record<string, UciSection>): StaticAssignment[] {
  return Object.values(dhcp).flatMap((s): StaticAssignment[] => {
    if (s['.type'] !== 'host' || !isIPv4(s.ip)) return [];
    const macs = unique(listOf(s.mac).flatMap((m) => normalizeMac(m) ?? []));
    if (!macs.length) return [];
    return [{ section: s['.name'], macs, ip: s.ip, name: typeof s.name === 'string' && s.name ? s.name : undefined }];
  });
}

/** A static assignment as it is, or as checkStaticIp would make it (no section yet for a new one). */
interface Candidate {
  ip: string;
  macs: string[];
  section?: string;
}

/** The ledger rules for one static assignment, most severe first. Needs the pools' entries filled in. */
function issuesFor(ctx: { pools: LedgerPool[]; statics: StaticAssignment[] }, s: Candidate): LedgerIssue[] {
  const n = ipToInt(s.ip);
  const base = { ip: s.ip, mac: s.macs[0] };
  const pool = ctx.pools.find((p) => inSubnet(rangeOf(p), n));
  const r = pool ? rangeOf(pool) : undefined;
  const out: LedgerIssue[] = [];
  if (!pool) out.push({ ...base, kind: 'static-outside', level: 'danger', others: [] });
  if (r && (n === r.network || n === r.broadcast || n === r.router)) {
    out.push({ ...base, kind: 'static-reserved', level: 'danger', others: [] });
  }
  const twinMacs = ctx.statics.filter((o) => o.ip === s.ip && o.section !== s.section).flatMap((o) => o.macs);
  if (twinMacs.length) out.push({ ...base, kind: 'static-duplicate', level: 'danger', others: unique(twinMacs) });
  const holders = (pool?.entries ?? []).filter(
    (e) =>
      e.ip === s.ip &&
      !s.macs.includes(e.mac) &&
      !twinMacs.includes(e.mac) &&
      (e.sources.includes('lease') || e.sources.includes('neighbor')),
  );
  if (holders.length) {
    out.push({
      ...base,
      kind: 'static-taken',
      level: 'danger',
      others: unique(holders.map((h) => h.mac)),
      via: holders.some((h) => h.sources.includes('lease')) ? 'lease' : 'neighbor',
    });
  }
  if (pool && r && inRange(pool, r, n)) out.push({ ...base, kind: 'static-in-pool', level: 'info', others: [] });
  return out;
}

export function buildLedger(input: LedgerInputs): Ledger {
  const pools = parsePools(input.network, input.dhcp);
  const statics = parseStatics(input.dhcp);
  const ranges = pools.map(rangeOf);
  const byKey = new Map<string, LedgerEntry>();

  /** The entry for an address/MAC pair inside one of the subnets; undefined outside all of them. */
  const entry = (ip: string, mac: string): LedgerEntry | undefined => {
    const n = ipToInt(ip);
    const i = ranges.findIndex((r) => inSubnet(r, n));
    if (i < 0) return undefined;
    const key = `${ip}|${mac}`;
    let e = byKey.get(key);
    if (!e) {
      e = { ip, mac, sources: [], inPool: inRange(pools[i], ranges[i], n) };
      byKey.set(key, e);
      pools[i].entries.push(e);
    }
    return e;
  };
  const seen = (e: LedgerEntry, source: LedgerSource) => {
    if (!e.sources.includes(source)) e.sources.push(source);
  };

  for (const s of statics) {
    for (const mac of s.macs) {
      const e = entry(s.ip, mac);
      if (!e) continue;
      seen(e, 'static');
      e.hostSection = s.section;
      if (!e.hostname && s.name) e.hostname = s.name;
    }
  }
  for (const l of input.leases) {
    const mac = normalizeMac(l.macaddr ?? '');
    const leaseSec = typeof l.expires === 'number' ? l.expires : null;
    if (!mac || !isIPv4(l.ipaddr) || (leaseSec !== null && leaseSec <= 0)) continue;
    const e = entry(l.ipaddr, mac);
    if (!e) continue;
    seen(e, 'lease');
    e.leaseSec = leaseSec;
    if (!e.hostname) e.hostname = shortName(l.hostname);
  }
  for (const nb of input.neighbors ?? []) {
    const mac = normalizeMac(nb.mac);
    if (!mac || !isIPv4(nb.ip) || GONE.has(nb.state)) continue;
    const e = entry(nb.ip, mac);
    if (e) seen(e, 'neighbor');
  }
  const hints = new Map(Object.entries(input.hints).map(([m, h]) => [normalizeMac(m), h]));
  for (const e of byKey.values()) {
    if (!e.hostname) e.hostname = shortName(hints.get(e.mac)?.name);
    if (!e.hostname) delete e.hostname;
  }

  for (const p of pools) {
    p.entries.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip) || a.mac.localeCompare(b.mac));
    p.used = new Set(
      p.entries
        .filter((e) => e.inPool && e.sources.includes('lease') && !e.sources.includes('static'))
        .map((e) => e.ip),
    ).size;
    p.usage = p.dynamic && p.size > 0 ? p.used / p.size : undefined;
  }

  const ctx = { pools, statics };
  const unplaced: LedgerIssue[] = [];
  statics.forEach((s, i) => {
    // A shared address is reported once, on the first of its assignments.
    const found = issuesFor(ctx, s).filter(
      (x) => x.kind !== 'static-duplicate' || !statics.slice(0, i).some((o) => o.ip === s.ip),
    );
    const n = ipToInt(s.ip);
    const at = ranges.findIndex((r) => inSubnet(r, n));
    (at >= 0 ? pools[at].issues : unplaced).push(...found);
  });

  return { pools, unplaced, neighborsChecked: input.neighbors !== undefined, statics };
}

/**
 * What the ledger rules say about reserving `ip` for the device with `mac`, before saving it: the first
 * conflict, or null. Being inside the dynamic range is no conflict (dnsmasq leases a reserved address to
 * nobody else). The device's own lease, neighbour entry and current reservation don't count.
 */
export function checkStaticIp(ledger: Ledger, ip: string, mac: string): LedgerIssue | null {
  const addr = ip.trim();
  const m = normalizeMac(mac);
  if (!m || !isIPv4(addr)) return null;
  const own = ledger.statics.find((s) => s.macs.includes(m));
  const macs = [m, ...(own?.macs ?? []).filter((x) => x !== m)];
  return issuesFor(ledger, { ip: addr, macs, section: own?.section }).find((i) => i.level === 'danger') ?? null;
}

const data = <T>(r: UbusResult | undefined): T | undefined => (r?.ok ? (r.data as T) : undefined);
const values = (r: UbusResult) => data<{ values?: Record<string, UciSection> }>(r)?.values ?? {};

/** One request: DHCP and network config, leases, host names and the neighbour table. */
export async function getDhcpLedger(conn: RouterConnection): Promise<Ledger> {
  const [dhcp, network, leases, hints, neigh] = await conn.batch([
    { object: 'uci', method: 'get', params: { config: 'dhcp' } },
    { object: 'uci', method: 'get', params: { config: 'network' } },
    { object: 'luci-rpc', method: 'getDHCPLeases' },
    { object: 'luci-rpc', method: 'getHostHints' },
    { object: 'file', method: 'exec', params: { command: '/sbin/ip', params: ['-4', 'neigh', 'show'] } },
  ]);
  if (!dhcp.ok) throw dhcp.error;
  if (!network.ok) throw network.error;
  if (!leases.ok) throw leases.error;
  const neighOut = data<{ code?: number; stdout?: string }>(neigh);
  return buildLedger({
    dhcp: values(dhcp),
    network: values(network),
    leases: data<{ dhcp_leases?: RawLease[] }>(leases)?.dhcp_leases ?? [],
    hints: data<LedgerInputs['hints']>(hints) ?? {},
    neighbors: neighOut && neighOut.code === 0 ? parseNeighbors(neighOut.stdout ?? '') : undefined,
  });
}
