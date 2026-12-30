import type { RouterConnection } from '../../connection/types';
import { uci, type UciSection } from '../../uci';
import { getFirewall, wanZoneNames, type Firewall } from '../firewall';
import { exec } from '../proxy/types';
import { parseNftExposure } from './nft';
import {
  ALL_PORTS,
  exposureKey,
  normalizePort,
  type Exposure,
  type ExposureEntry,
  type ExposureItem,
  type ExposureKind,
  type ExposureOrigin,
  type ExposureProto,
  type ExposureState,
  type KernelItem,
} from './types';
import { getUpnpLeases, upnpSectionOn, type UpnpLease } from './upnp';

export * from './types';
export * from './upnp';
export { parseNftExposure } from './nft';

/** cgi-io runs argv[0] with execv: older versions do not search PATH. */
export const NFT = '/usr/sbin/nft';
/**
 * Exactly what luci-mod-status's ACL grants (`/usr/sbin/nft --terse --json list ruleset`): rpcd and cgi-io
 * match the whole command line, so `-j -t` would be refused. --terse leaves out set elements, which can
 * run into megabytes (banIP, adblock).
 */
export const NFT_ARGS: readonly string[] = ['--terse', '--json', 'list', 'ruleset'];

/** Options that only let some senders, times or rates through. */
const RESTRICTING = new Set([
  'src_ip',
  'src_mac',
  'src_port',
  'src_dip',
  'ipset',
  'limit',
  'limit_burst',
  'extra',
  'mark',
  'helper',
  'start_time',
  'stop_time',
  'start_date',
  'stop_date',
  'weekdays',
  'monthdays',
]);
const restrictedBy = (extra: string[]) => extra.some((k) => RESTRICTING.has(k));

function protosOf(list: string[]): ExposureProto[] {
  const out = new Set<ExposureProto>();
  for (const p of list) {
    if (p === 'tcp' || p === 'tcpudp') out.add('tcp');
    if (p === 'udp' || p === 'tcpudp') out.add('udp');
  }
  return [...out];
}

export type ConfigItem = ExposureItem & { section: string };

/**
 * The ways in the firewall settings open: enabled WAN (or '*') port forwards and ACCEPT rules with tcp/udp.
 * A forward without src_dport takes every port (a DMZ host); one without dest_ip goes to the router
 * (fw4 compiles it to `redirect`).
 */
export function configExposure(fw: Firewall): ConfigItem[] {
  const wan = wanZoneNames(fw);
  const fromWan = (src: string | undefined) => src === '*' || (!!src && wan.has(src));
  const out: ConfigItem[] = [];
  for (const f of fw.forwards) {
    const ext = f.externalPort.trim() ? normalizePort(f.externalPort.trim()) : ALL_PORTS;
    if (!f.enabled || !fromWan(f.srcZone) || !ext) continue;
    const int = (f.internalPort && normalizePort(f.internalPort)) || ext;
    for (const proto of protosOf(f.protocols)) {
      out.push({
        kind: 'forward',
        proto,
        extPort: ext,
        target: f.internalIp.trim() || 'router',
        intPort: int,
        restricted: restrictedBy(f.extra),
        section: f.section,
        ...(f.name ? { name: f.name } : {}),
      });
    }
  }
  for (const r of fw.rules) {
    if (!r.enabled || r.managed || !fromWan(r.src) || r.target !== 'ACCEPT') continue;
    const ports = r.destPort ? r.destPort.split(/\s+/).map(normalizePort) : [ALL_PORTS];
    const targets = r.dest === undefined ? ['router'] : r.destIp.length ? r.destIp : [`zone:${r.dest}`];
    // To the router, dest_ip picks which of its addresses.
    const restricted = r.srcIp.length > 0 || restrictedBy(r.extra) || (r.dest === undefined && r.destIp.length > 0);
    for (const proto of protosOf(r.protocols)) {
      for (const port of ports) {
        if (!port) continue;
        for (const target of targets) {
          out.push({
            kind: 'rule',
            proto,
            extPort: port,
            target,
            intPort: port,
            restricted,
            section: r.section,
            ...(r.name ? { name: r.name } : {}),
          });
        }
      }
    }
  }
  return out;
}

/** OpenWrt's default WAN rules that open a port: listed apart, never warned about. */
const BUILTIN: Record<string, string> = {
  'Allow-DHCP-Renew': 'udp|68',
  'Allow-DHCPv6': 'udp|546',
  'Allow-ISAKMP': 'udp|500',
};
const isBuiltin = (e: ExposureItem) => e.kind === 'rule' && !!e.name && BUILTIN[e.name] === `${e.proto}|${e.extPort}`;

const STATE_ORDER: Record<ExposureState, number> = { 'kernel-only': 0, 'config-only': 1, consistent: 2, unchecked: 2 };
const KIND_ORDER: Record<ExposureKind, number> = { forward: 0, upnp: 1, rule: 2 };
const firstPort = (p: string) => Number(p.split('-')[0]);
const byAttention = (a: ExposureEntry, b: ExposureEntry) =>
  STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
  KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
  firstPort(a.extPort) - firstPort(b.extPort) ||
  a.proto.localeCompare(b.proto);

/** Settings and leases against the live ruleset (null: it could not be read). */
export function mergeExposure(config: ConfigItem[], leases: UpnpLease[], kernel: KernelItem[] | null): ExposureEntry[] {
  const live = new Map((kernel ?? []).map((k) => [exposureKey(k), k]));
  const entries = new Map<string, ExposureEntry>();
  const add = (item: ExposureItem, origin: ExposureOrigin, extra: Partial<ExposureEntry>) => {
    const key = exposureKey(item);
    const k = live.get(key);
    const seen = entries.get(key);
    // Two settings open the same port: one unrestricted copy makes it open (as dedupe in nft.ts).
    if (seen) {
      seen.restricted &&= item.restricted || (k?.restricted ?? false);
      return;
    }
    const name = item.name ?? k?.name;
    entries.set(key, {
      ...item,
      ...(name ? { name } : {}),
      key,
      origin,
      restricted: item.restricted || (k?.restricted ?? false),
      state: kernel === null ? 'unchecked' : k ? 'consistent' : 'config-only',
      builtin: false,
      ...extra,
    });
  };
  for (const { section, ...item } of config) add(item, 'firewall', { section });
  for (const l of leases) {
    add(
      {
        kind: 'upnp',
        proto: l.proto,
        extPort: String(l.extPort),
        target: l.ip,
        intPort: String(l.intPort),
        restricted: false,
        ...(l.description ? { name: l.description } : {}),
      },
      'upnp',
      { lease: l },
    );
  }
  for (const [key, { origin, ...item }] of live) {
    if (!entries.has(key)) entries.set(key, { ...item, key, origin, state: 'kernel-only', builtin: false });
  }
  return [...entries.values()].map((e) => ({ ...e, builtin: isBuiltin(e) })).sort(byAttention);
}

/**
 * get_status's pattern skips miniupnpd rules with extra matches (a remote host) while their lease lines still
 * count, so its `num` can name the line before. A live UPnP rule no LuCI lease matches shows that: then
 * none of them is revoked through LuCI.
 */
export function guardLuciLeases(leases: UpnpLease[], kernel: KernelItem[]): UpnpLease[] {
  const leased = new Set(leases.map((l) => [l.proto, l.extPort, l.ip, l.intPort].join('|')));
  const unmatched = kernel.some(
    (k) => k.kind === 'upnp' && !leased.has([k.proto, k.extPort, k.target, k.intPort].join('|')),
  );
  if (!unmatched) return leases;
  return leases.map((l) => (l.ref.via === 'luci' ? { ...l, ref: { ...l.ref, revocable: false } } : l));
}

/** `nft --json` output, or null: fw3 (no nft), no permission, or nft failed (cgi-exec then answers with error text). */
async function readNftRuleset(conn: RouterConnection): Promise<unknown> {
  try {
    const text = conn.cgiExec
      ? await conn.cgiExec([NFT, ...NFT_ARGS], { timeoutMs: 20_000 })
      : (await exec(conn, NFT, [...NFT_ARGS], 20_000)).stdout;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** What the caller already read (the security checkup reads firewall and upnpd anyway). */
export interface ExposureInputs {
  firewall?: Firewall;
  /** upnpd's sections; null: upnpd is not installed. */
  upnpd?: UciSection[] | null;
}

/** Every way in from the internet: settings, UPnP leases and the live ruleset, lined up. Read-only. */
export async function getExposure(conn: RouterConnection, known: ExposureInputs = {}): Promise<Exposure> {
  const [firewall, upnpd] = await Promise.all([
    known.firewall ?? getFirewall(conn),
    known.upnpd !== undefined
      ? known.upnpd
      : uci
          .get(conn, 'upnpd')
          .then((v) => Object.values(v))
          .catch(() => null),
  ]);
  const upnpEnabled = !!upnpd?.some(upnpSectionOn);
  const [ruleset, leases] = await Promise.all([
    readNftRuleset(conn),
    upnpEnabled && upnpd ? getUpnpLeases(conn, upnpd).catch(() => []) : Promise.resolve([]),
  ]);
  const kernel = ruleset === null ? null : parseNftExposure(ruleset, wanZoneNames(firewall));
  const checked = !!kernel?.checked;
  return {
    entries: mergeExposure(
      configExposure(firewall),
      checked ? guardLuciLeases(leases, kernel!.items) : leases,
      checked ? kernel!.items : null,
    ),
    kernelChecked: checked,
    upnpEnabled,
  };
}
