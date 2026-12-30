import { parsePortRange } from '../firewall';
import type { UpnpLease } from './upnp';

/** A way in from the internet: a port forward (DNAT), a traffic rule that accepts, or a UPnP mapping. */
export type ExposureKind = 'forward' | 'rule' | 'upnp';
export type ExposureProto = 'tcp' | 'udp';
/** Who opened it: the firewall settings, miniupnpd, or a program with its own nftables table. */
export type ExposureOrigin = 'firewall' | 'upnp' | 'other';
/**
 * consistent: in the settings and in the live ruleset. config-only: in the settings, not live (not applied,
 * or a lease miniupnpd no longer holds). kernel-only: live, not in the settings (another program added it).
 * unchecked: the live ruleset could not be read.
 */
export type ExposureState = 'consistent' | 'config-only' | 'kernel-only' | 'unchecked';

/** One way in, as one side (settings, lease file or live ruleset) states it. */
export interface ExposureItem {
  kind: ExposureKind;
  proto: ExposureProto;
  /** "80" or "8000-8100". */
  extPort: string;
  /** 'router' (the router itself), an address, or a whole zone ('zone:lan', 'zone:*'). */
  target: string;
  /** Port or range on the target: extPort unless remapped. */
  intPort: string;
  /** Only some senders, times or rates get in. */
  restricted: boolean;
  /** uci name, fw4 rule comment or UPnP description. */
  name?: string;
}

export interface KernelItem extends ExposureItem {
  origin: ExposureOrigin;
}

export interface ExposureEntry extends ExposureItem {
  key: string;
  state: ExposureState;
  origin: ExposureOrigin;
  /** One of OpenWrt's default rules (DHCP renewal and the like). */
  builtin: boolean;
  /** The uci section of a port forward or traffic rule, to edit it. */
  section?: string;
  /** A UPnP mapping's lease, to revoke it. */
  lease?: UpnpLease;
}

export interface Exposure {
  /** Worst first: kernel-only, config-only, then the rest. */
  entries: ExposureEntry[];
  /** The live ruleset (fw4 through nft) was read and compared. */
  kernelChecked: boolean;
  /** miniupnpd is enabled in uci, so its leases were read. */
  upnpEnabled: boolean;
}

/** A rule or forward that names no port opens all of them. */
export const ALL_PORTS = '1-65535';

/** What lines a setting up with the live rule it compiles to. */
export const exposureKey = (i: ExposureItem) => [i.kind, i.proto, i.extPort, i.target, i.intPort].join('|');

const rangeText = (a: number, b: number) => (a === b ? String(a) : `${a}-${b}`);

/** A port or range from uci ("80", "8000-8100", "8000:8100") or nft JSON (80, { range: [8000, 8100] }). */
export function normalizePort(v: unknown): string | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= 65535 ? String(v) : null;
  if (typeof v === 'string') {
    const r = parsePortRange(v.replace(':', '-'));
    return r ? rangeText(r[0], r[1]) : null;
  }
  const range = v && typeof v === 'object' ? (v as { range?: unknown }).range : undefined;
  if (Array.isArray(range) && range.length === 2) {
    const [a, b] = range.map((x) => normalizePort(x));
    return a && b && Number(a) <= Number(b) ? rangeText(Number(a), Number(b)) : null;
  }
  return null;
}
