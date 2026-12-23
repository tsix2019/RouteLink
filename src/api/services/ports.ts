import type { RouterConnection } from '../connection/types';
import type { UciSection } from '../uci';
import type { UbusResult } from '../ubus/types';
import { parseVlans, type BoardJson } from './vlan';

/**
 * NW-4: physical Ethernet ports with link state, speed/duplex and counters.
 *
 * Sources, per OpenWrt release:
 * - `luci-rpc getNetworkDevices` (every supported release): carrier, `link.speed`/`link.duplex` (-1 / "unknown"
 *   when the driver does not say), MAC, MTU, bridge (`master`), counters. DSA user ports have devtype "dsa".
 * - `network.device status` (LuCI grants it from 25.12; denied on 23.05/24.10): autoneg, and a speed like
 *   "1000F" when getNetworkDevices has none.
 * - swconfig switches (board.json `switch`): the ports are not network devices; `luci getSwconfigPortState`
 *   gives link/speed/duplex per switch port. They have no counters.
 * - board.json `network` and the uci network config give each port its role (WAN / LAN n) and interfaces.
 */

export type Duplex = 'full' | 'half';

export type PortRole = { kind: 'wan' } | { kind: 'lan'; index?: number } | { kind: 'other' };

export interface PortCounters {
  rxBytes: number;
  txBytes: number;
  rxPackets: number;
  txPackets: number;
  rxErrors: number;
  txErrors: number;
  rxDropped: number;
  txDropped: number;
}

export interface EthernetPort {
  /** Unique key: the network device ("lan1", "eth0"), or "switch0:3" for a swconfig switch port. */
  id: string;
  /** Network device behind the port; absent for swconfig switch ports. */
  device?: string;
  role: PortRole;
  /** Cable plugged in and link negotiated. */
  carrier: boolean;
  /** Administratively up. */
  up: boolean;
  speedMbps?: number;
  duplex?: Duplex;
  autoneg?: boolean;
  mac?: string;
  mtu?: number;
  counters?: PortCounters;
  /** Bridge the port is a member of ("br-lan"). */
  bridge?: string;
  /** Logical interfaces (uci network) using the port, directly or through its bridge / VLANs. */
  interfaces: string[];
  switchPort?: { switch: string; port: number };
}

// ---- getNetworkDevices ----

export interface RawNetDevice {
  name?: string;
  devtype?: string;
  type?: number;
  wireless?: boolean;
  up?: boolean;
  mtu?: number;
  mac?: string;
  master?: string;
  bridge?: boolean;
  ports?: string[];
  stats?: Partial<
    Record<
      'rx_bytes' | 'tx_bytes' | 'rx_packets' | 'tx_packets' | 'rx_errors' | 'tx_errors' | 'rx_dropped' | 'tx_dropped',
      number
    >
  >;
  link?: { speed?: number; duplex?: string; carrier?: boolean };
}

/** Kernel "unknown" speeds: -1 (SPEED_UNKNOWN), its unsigned forms, 0. */
export function normalizeSpeed(speed: unknown): number | undefined {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return undefined;
  if (speed <= 0 || speed === 0xffff || speed >= 0xffffffff) return undefined;
  return speed;
}

export function normalizeDuplex(duplex: unknown): Duplex | undefined {
  if (duplex === true) return 'full';
  if (typeof duplex !== 'string') return undefined;
  const d = duplex.toLowerCase();
  return d.startsWith('full') ? 'full' : d.startsWith('half') ? 'half' : undefined;
}

const VIRTUAL = /^(lo|veth|docker|dummy|ifb|teql|bond|gre|sit|ip6|tun|tap|hwsim|wg|ppp|l2tp)/;

/** Ethernet-like devices only: no bridges, VLANs, Wi-Fi, tunnels or loopback. */
function isEthernetCandidate(name: string, d: RawNetDevice): boolean {
  if (d.wireless || d.bridge || Array.isArray(d.ports)) return false;
  if (d.type !== undefined && d.type !== 1) return false; // ARPHRD_ETHER
  if (d.devtype && d.devtype !== 'ethernet' && d.devtype !== 'dsa') return false;
  return !name.includes('.') && !name.includes('@') && !VIRTUAL.test(name);
}

function countersOf(d: RawNetDevice): PortCounters | undefined {
  const s = d.stats;
  if (!s) return undefined;
  return {
    rxBytes: s.rx_bytes ?? 0,
    txBytes: s.tx_bytes ?? 0,
    rxPackets: s.rx_packets ?? 0,
    txPackets: s.tx_packets ?? 0,
    rxErrors: s.rx_errors ?? 0,
    txErrors: s.tx_errors ?? 0,
    rxDropped: s.rx_dropped ?? 0,
    txDropped: s.tx_dropped ?? 0,
  };
}

// ---- network.device status ----

export interface DeviceLinkStatus {
  carrier?: boolean;
  speedMbps?: number;
  duplex?: Duplex;
  autoneg?: boolean;
}

/** netifd's speed string: "1000F", "100H", "2500F". */
export function parseNetifdSpeed(speed: unknown): { speedMbps?: number; duplex?: Duplex } {
  if (typeof speed !== 'string') return {};
  const m = /^(\d+)([FH])?$/i.exec(speed.trim());
  if (!m) return {};
  const duplex = m[2] ? (m[2].toUpperCase() === 'F' ? 'full' : 'half') : undefined;
  return { speedMbps: normalizeSpeed(Number(m[1])), duplex };
}

export function parseDeviceStatus(raw: unknown): Record<string, DeviceLinkStatus> {
  const out: Record<string, DeviceLinkStatus> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const d = v as { carrier?: unknown; speed?: unknown; autoneg?: unknown };
    out[name] = {
      carrier: typeof d.carrier === 'boolean' ? d.carrier : undefined,
      ...parseNetifdSpeed(d.speed),
      autoneg: typeof d.autoneg === 'boolean' ? d.autoneg : undefined,
    };
  }
  return out;
}

// ---- swconfig ----

export interface SwitchPortState {
  port: number;
  link: boolean;
  speedMbps?: number;
  duplex?: Duplex;
  autoneg?: boolean;
}

/** `luci getSwconfigPortState`: `{ result: [{ port, link, speed, duplex, auto? }] }` (or the bare array). */
export function parseSwconfigPortState(raw: unknown): SwitchPortState[] {
  const list = Array.isArray(raw) ? raw : (raw as { result?: unknown } | undefined)?.result;
  if (!Array.isArray(list)) return [];
  return list.flatMap((p: Record<string, unknown>) => {
    const port = Number(p?.port);
    if (!Number.isInteger(port)) return [];
    const link = p.link === true || p.link === 'up';
    return [
      {
        port,
        link,
        speedMbps: link ? normalizeSpeed(Number(p.speed)) : undefined,
        duplex: link ? normalizeDuplex(p.duplex) : undefined,
        autoneg: typeof p.auto === 'boolean' ? p.auto : undefined,
      },
    ];
  });
}

// ---- roles and membership ----

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).flatMap((x) => String(x).split(/\s+/)).filter(Boolean);
const baseDevice = (dev: string) => dev.replace(/\.\d+$/, '');

/** Board roles of network devices: "wan" / "lan" plus the position in board.json's port list. */
function boardRoles(board: BoardJson): Map<string, { role: string; position?: number }> {
  const roles = new Map<string, { role: string; position?: number }>();
  const network = (board.network ?? {}) as Record<string, { device?: string; ports?: string[] }>;
  for (const [role, spec] of Object.entries(network)) {
    const ports = list(spec?.ports);
    ports.forEach((p, i) => roles.set(p, { role, position: ports.length > 1 ? i + 1 : undefined }));
    if (spec?.device) roles.set(baseDevice(spec.device), { role });
  }
  return roles;
}

const roleFrom = (name: string): PortRole['kind'] => (/^wan/.test(name) ? 'wan' : /^lan/.test(name) ? 'lan' : 'other');

/** uci interfaces by the device they use; "@wan" aliases resolve one level. */
function interfaceDevices(sections: UciSection[]): { iface: string; devices: string[] }[] {
  const ifaces = sections.filter((s) => s['.type'] === 'interface' && s['.name'] !== 'loopback');
  const own = new Map(ifaces.map((s) => [s['.name'], [...list(s.device), ...list(s.ifname)]]));
  return ifaces.map((s) => ({
    iface: s['.name'],
    devices: (own.get(s['.name']) ?? []).flatMap((d) => (d.startsWith('@') ? (own.get(d.slice(1)) ?? []) : [d])),
  }));
}

function interfacesOf(uses: { iface: string; devices: string[] }[], names: (string | undefined)[]): string[] {
  const wanted = new Set(names.filter((n): n is string => !!n));
  return uses.filter((u) => u.devices.some((d) => wanted.has(baseDevice(d)))).map((u) => u.iface);
}

function uciBridgeOf(sections: UciSection[], port: string): string | undefined {
  const br = sections.find((s) => s['.type'] === 'device' && s.type === 'bridge' && list(s.ports).includes(port));
  return br?.name ? String(br.name) : undefined;
}

// ---- assembling ----

export interface PortSources {
  devices: Record<string, RawNetDevice>;
  status?: Record<string, DeviceLinkStatus>;
  board?: BoardJson;
  /** uci network values. */
  network?: Record<string, UciSection>;
  /** By switch name. */
  switches?: Record<string, SwitchPortState[]>;
}

const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** WAN first, then LAN ports by number, then the rest by name. */
export function sortPorts(ports: EthernetPort[]): EthernetPort[] {
  const rank = (p: EthernetPort) => (p.role.kind === 'wan' ? 0 : p.role.kind === 'lan' ? 1 : 2);
  return [...ports].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.role.kind === 'lan' && b.role.kind === 'lan' ? (a.role.index ?? 0) - (b.role.index ?? 0) : 0) ||
      naturalCompare(a.id, b.id),
  );
}

/** Numbers LAN ports when there are several and the names/board did not number them all. */
function numberLans(ports: { port: EthernetPort; position?: number }[]) {
  const lans = ports.filter((p) => p.port.role.kind === 'lan');
  if (lans.length < 2) return;
  const taken = new Set<number>();
  for (const p of lans) {
    const m = /^lan(\d+)$/.exec(p.port.device ?? '');
    const index = m ? Number(m[1]) : p.position;
    if (index !== undefined && !taken.has(index)) {
      p.port.role = { kind: 'lan', index };
      taken.add(index);
    }
  }
  let next = 1;
  for (const p of lans.sort((a, b) => naturalCompare(a.port.id, b.port.id))) {
    if (p.port.role.kind === 'lan' && p.port.role.index !== undefined) continue;
    while (taken.has(next)) next++;
    p.port.role = { kind: 'lan', index: next };
    taken.add(next);
  }
}

export function buildPorts(src: PortSources): EthernetPort[] {
  const board = src.board ?? {};
  const sections = Object.values(src.network ?? {}).sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));
  const uses = interfaceDevices(sections);
  const roles = boardRoles(board);
  const switchCpus = new Set(
    Object.values(board.switch ?? {}).flatMap((sw) => (sw.ports ?? []).flatMap((p) => (p.device ? [p.device] : []))),
  );

  const candidates = Object.entries(src.devices).filter(
    ([name, d]) => isEthernetCandidate(name, d) && !switchCpus.has(name),
  );
  // DSA: the conduit (eth0 behind lan1…lan4) is no port of its own unless something uses it directly.
  const dsa = candidates.some(([, d]) => d.devtype === 'dsa');
  const kept = candidates.filter(
    ([name, d]) =>
      !dsa || d.devtype === 'dsa' || !!d.master || roles.has(name) || interfacesOf(uses, [name]).length > 0,
  );

  const built = kept.map(([name, d]) => {
    const st = src.status?.[name];
    const bridge = d.master ?? uciBridgeOf(sections, name);
    const interfaces = interfacesOf(uses, [name, bridge]);
    const boardRole = roles.get(name);
    const kind =
      boardRole && roleFrom(boardRole.role) !== 'other'
        ? roleFrom(boardRole.role)
        : roleFrom(name) !== 'other'
          ? roleFrom(name)
          : interfaces.some((i) => roleFrom(i) === 'wan')
            ? 'wan'
            : interfaces.some((i) => roleFrom(i) === 'lan')
              ? 'lan'
              : 'other';
    const carrier = d.link?.carrier ?? st?.carrier ?? false;
    const port: EthernetPort = {
      id: name,
      device: name,
      role: { kind } as PortRole,
      carrier,
      up: d.up ?? false,
      speedMbps: carrier ? (normalizeSpeed(d.link?.speed) ?? st?.speedMbps) : undefined,
      duplex: carrier ? (normalizeDuplex(d.link?.duplex) ?? st?.duplex) : undefined,
      autoneg: st?.autoneg,
      mac: d.mac,
      mtu: d.mtu,
      counters: countersOf(d),
      bridge,
      interfaces,
    };
    return { port, position: boardRole?.position };
  });

  // swconfig switch ports, labelled by board.json's roles.
  const vlans = src.network ? parseVlans(src.network, board) : { kind: 'none' as const };
  for (const [sw, layout] of Object.entries(board.switch ?? {})) {
    const states = src.switches?.[sw] ?? [];
    const specs = (layout.ports ?? []).filter((p) => typeof p.num === 'number' && !p.device && p.role);
    for (const spec of specs) {
      const st = states.find((s) => s.port === spec.num);
      const id = String(spec.num);
      const interfaces =
        vlans.kind === 'swconfig' && vlans.switchName === sw
          ? [...new Set(vlans.vlans.filter((v) => (v.members[id]?.mode ?? 'off') !== 'off').flatMap((v) => v.usedBy))]
          : [];
      built.push({
        port: {
          id: `${sw}:${spec.num}`,
          role: { kind: roleFrom(spec.role!) } as PortRole,
          carrier: st?.link ?? false,
          up: true,
          speedMbps: st?.speedMbps,
          duplex: st?.duplex,
          autoneg: st?.autoneg,
          interfaces,
          switchPort: { switch: sw, port: spec.num },
        },
        position: spec.index,
      });
    }
  }

  numberLans(built);
  return sortPorts(built.map((b) => b.port));
}

export async function getPorts(conn: RouterConnection): Promise<EthernetPort[]> {
  const [devices, board, network, status] = await conn.batch([
    { object: 'luci-rpc', method: 'getNetworkDevices' },
    { object: 'luci-rpc', method: 'getBoardJSON' },
    { object: 'uci', method: 'get', params: { config: 'network' } },
    { object: 'network.device', method: 'status' },
  ]);
  if (!devices.ok) throw devices.error;
  const boardJson = board.ok ? (board.data as BoardJson) : {};
  const switchNames = Object.keys(boardJson.switch ?? {});
  const switches: Record<string, SwitchPortState[]> = {};
  if (switchNames.length) {
    const states = await conn.batch(
      switchNames.map((sw) => ({ object: 'luci', method: 'getSwconfigPortState', params: { switch: sw } })),
    );
    states.forEach((r: UbusResult, i) => {
      if (r.ok) switches[switchNames[i]] = parseSwconfigPortState(r.data);
    });
  }
  return buildPorts({
    devices: devices.data as Record<string, RawNetDevice>,
    board: boardJson,
    network: network.ok ? ((network.data as { values?: Record<string, UciSection> }).values ?? {}) : undefined,
    status: status.ok ? parseDeviceStatus(status.data) : undefined,
    switches,
  });
}
