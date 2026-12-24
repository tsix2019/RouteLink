import type { RouterConnection } from '../connection/types';
import { uci, type UciSection } from '../uci';
import type { UbusCall, UbusResult } from '../ubus/types';
import type { Band } from './clients';
import { parseRadios } from './wireless';

/**
 * Wireless roaming and mesh status of one router: 802.11r/k/v options of its access-point networks, the
 * radios' channels, 802.11s mesh interfaces with their peers, and the band-steering daemons (usteer,
 * DAWN). Changes cover the fast-roaming options only; mesh and steering are shown, not configured.
 */

export interface FastRoaming {
  /** 802.11r fast transition (`ieee80211r`). */
  ft: boolean;
  /** `mobility_domain`, 4 hex digits; unset: OpenWrt derives it from the SSID. */
  mobilityDomain?: string;
  /** FT over the distribution system (`ft_over_ds`); OpenWrt's default is over the air. */
  ftOverDs: boolean;
  /** Derive FT keys locally from the passphrase (`ft_psk_generate_local`); default on for personal networks. */
  ftPskGenerateLocal: boolean;
  /** 802.11k neighbour reports (`ieee80211k`). */
  rrm: boolean;
  /** 802.11v BSS transition management (`bss_transition`). */
  btm: boolean;
}

export interface RoamingNetwork extends FastRoaming {
  section: string;
  radio: string;
  band: Band;
  ssid: string;
  encryption: string;
  key?: string;
  ifname?: string;
  up: boolean;
  disabled: boolean;
}

export interface RadioState {
  name: string;
  band: Band;
  /** The channel in use (from iwinfo when the config says auto); 0 when unknown. */
  channel: number;
  /** Configured channel, "auto" or a number. */
  configured: string;
  htmode?: string;
  disabled: boolean;
  /** Access-point interfaces that are up. */
  ifnames: string[];
}

export interface MeshPeer {
  mac: string;
  signal: number;
  inactiveMs?: number;
  /** kbit/s */
  rxRate?: number;
  txRate?: number;
}

export interface MeshNetwork {
  section: string;
  radio: string;
  band: Band;
  meshId: string;
  encryption: string;
  ifname?: string;
  up: boolean;
  disabled: boolean;
  /** Layer-2 forwarding of the mesh (`mesh_fwding`); on unless switched off. */
  forwarding: boolean;
  peers: MeshPeer[];
}

export type SteeringName = 'usteer' | 'dawn';

export interface SteeringDaemon {
  name: SteeringName;
  /** Its uci config exists. */
  installed: boolean;
  /** Its ubus object answers. */
  running: boolean;
  /** Access points it knows: this router's own interfaces plus those learnt from other nodes. */
  nodes?: number;
  /** Other routers running it that it talks to. */
  peers?: number;
  /** Clients it tracks. */
  clients?: number;
}

export interface RoamingSupport {
  /** hostapd was built with 802.11r (`luci getFeatures`); undefined when unknown. */
  ft?: boolean;
  /** hostapd answers on ubus (full or basic wpad): 802.11k/v are available. */
  hostapd: boolean;
}

export interface RoamingStatus {
  radios: RadioState[];
  networks: RoamingNetwork[];
  mesh: MeshNetwork[];
  steering: SteeringDaemon[];
  support: RoamingSupport;
}

const flag = (v: unknown): boolean | undefined =>
  v === undefined || v === '' ? undefined : v === true || v === '1' || v === 1 || v === 'true';

/** Encryption families whose FT keys OpenWrt derives from the passphrase by default. */
export const isPersonal = (encryption: string) => /^(psk|sae)/.test(encryption);

/** OpenWrt's defaults (hostapd.sh) applied to a wifi-iface section. */
export function fastRoamingOf(s: Record<string, unknown>): FastRoaming {
  const md = typeof s.mobility_domain === 'string' && s.mobility_domain ? s.mobility_domain.toLowerCase() : undefined;
  return {
    ft: flag(s.ieee80211r) ?? false,
    mobilityDomain: md,
    ftOverDs: flag(s.ft_over_ds) ?? false,
    ftPskGenerateLocal: flag(s.ft_psk_generate_local) ?? isPersonal(String(s.encryption ?? 'none')),
    rrm: flag(s.ieee80211k) ?? false,
    btm: flag(s.bss_transition) ?? false,
  };
}

export const isMobilityDomain = (v: string) => /^[0-9a-f]{4}$/i.test(v);

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const count = (v: unknown) => Object.keys(obj(v)).length;

/** usteer: `local_info` and `remote_info` are keyed by node, `remote_hosts` by peer address. */
export function parseUsteer(
  installed: boolean,
  local: unknown,
  remote: unknown,
  hosts: unknown,
  clients: unknown,
): SteeringDaemon {
  if (local === undefined) return { name: 'usteer', installed, running: false };
  const tracked = new Set<string>();
  for (const node of Object.values(obj(clients))) for (const mac of Object.keys(obj(node))) tracked.add(mac);
  return {
    name: 'usteer',
    installed: true,
    running: true,
    nodes: count(local) + count(remote),
    peers: count(hosts),
    clients: clients === undefined ? undefined : tracked.size,
  };
}

/** DAWN: `get_network` is SSID → BSSID → AP with its clients. */
export function parseDawn(installed: boolean, network: unknown): SteeringDaemon {
  if (network === undefined) return { name: 'dawn', installed, running: false };
  let nodes = 0;
  const tracked = new Set<string>();
  for (const aps of Object.values(obj(network))) {
    for (const ap of Object.values(obj(aps))) {
      nodes++;
      for (const mac of Object.keys(obj(obj(ap).clients))) tracked.add(mac);
    }
  }
  return { name: 'dawn', installed: true, running: true, nodes, peers: Math.max(0, nodes - 1), clients: tracked.size };
}

export function parseMeshPeers(raw: unknown): MeshPeer[] {
  const results = (raw as { results?: Raw[] } | undefined)?.results ?? [];
  return results.map((s) => ({
    mac: String(s.mac ?? '').toUpperCase(),
    signal: Number(s.signal ?? 0),
    inactiveMs: s.inactive === undefined ? undefined : Number(s.inactive),
    rxRate: (s.rx as { rate?: number } | undefined)?.rate,
    txRate: (s.tx as { rate?: number } | undefined)?.rate,
  }));
}

const data = <T>(r: UbusResult | undefined): T | undefined => (r?.ok ? (r.data as T) : undefined);
const values = (r: UbusResult | undefined) => data<{ values?: Record<string, UciSection> }>(r)?.values;

export async function getRoamingStatus(conn: RouterConnection): Promise<RoamingStatus> {
  const [status, wireless, features, usteerCfg, dawnCfg, uLocal, uRemote, uHosts, uClients, dawnNet] =
    await conn.batch([
      { object: 'luci-rpc', method: 'getWirelessDevices' },
      { object: 'uci', method: 'get', params: { config: 'wireless' } },
      { object: 'luci', method: 'getFeatures' },
      { object: 'uci', method: 'get', params: { config: 'usteer' } },
      { object: 'uci', method: 'get', params: { config: 'dawn' } },
      { object: 'usteer', method: 'local_info' },
      { object: 'usteer', method: 'remote_info' },
      { object: 'usteer', method: 'remote_hosts' },
      { object: 'usteer', method: 'connected_clients' },
      { object: 'dawn', method: 'get_network' },
    ]);
  if (!wireless.ok && wireless.error.code !== 'NOT_FOUND') throw wireless.error;
  const config = values(wireless) ?? {};
  const radios = parseRadios(data(status) ?? {}, config);

  const apIfnames = radios.map((r) => r.networks.find((n) => n.mode === 'ap' && n.up && n.ifname)?.ifname);
  const meshNets = radios.flatMap((r) => r.networks.filter((n) => n.mode === 'mesh').map((n) => ({ ...n, band: r.band })));
  const firstAp = apIfnames.find(Boolean);
  const calls: UbusCall[] = [
    ...apIfnames.map((ifname) => ({ object: 'iwinfo', method: 'info', params: { device: ifname ?? '' } })),
    ...meshNets.map((n) => ({ object: 'iwinfo', method: 'assoclist', params: { device: n.ifname ?? '' } })),
    ...(firstAp ? [{ object: `hostapd.${firstAp}`, method: 'get_features' }] : []),
  ];
  const second = calls.length ? await conn.batch(calls) : [];
  const info = (i: number) => (apIfnames[i] ? data<{ channel?: number }>(second[i]) : undefined);
  const peers = (i: number) =>
    meshNets[i].up ? parseMeshPeers(data(second[apIfnames.length + i])) : ([] as MeshPeer[]);
  const hostapd = !!firstAp && !!second[second.length - 1]?.ok;

  const hostapdFeatures = obj(obj(data(features)).hostapd);
  const ft = typeof hostapdFeatures['11r'] === 'boolean' ? (hostapdFeatures['11r'] as boolean) : undefined;
  const section = (name: string) => config[name] ?? ({} as Raw);

  return {
    radios: radios.map((r, i) => {
      const configured = Number(r.channel);
      return {
        name: r.name,
        band: r.band,
        channel: Number.isFinite(configured) && configured > 0 ? configured : (info(i)?.channel ?? 0),
        configured: r.channel,
        htmode: r.htmode,
        disabled: r.disabled,
        ifnames: r.networks.filter((n) => n.mode === 'ap' && n.up && n.ifname).map((n) => n.ifname!),
      };
    }),
    networks: radios.flatMap((r) =>
      r.networks
        .filter((n) => n.mode === 'ap')
        .map((n) => ({
          section: n.section,
          radio: r.name,
          band: r.band,
          ssid: n.ssid,
          encryption: n.encryption,
          key: n.key,
          ifname: n.ifname,
          up: n.up,
          disabled: n.disabled,
          ...fastRoamingOf(section(n.section)),
        })),
    ),
    mesh: meshNets.map((n, i) => {
      const s = section(n.section);
      return {
        section: n.section,
        radio: n.radio,
        band: n.band,
        meshId: typeof s.mesh_id === 'string' ? s.mesh_id : '',
        encryption: n.encryption,
        ifname: n.ifname,
        up: n.up,
        disabled: n.disabled,
        forwarding: flag(s.mesh_fwding) ?? true,
        peers: peers(i),
      };
    }),
    steering: [
      parseUsteer(!!values(usteerCfg), data(uLocal), data(uRemote), data(uHosts), data(uClients)),
      parseDawn(!!values(dawnCfg), data(dawnNet)),
    ],
    support: { ft, hostapd },
  };
}

export type RoamingPatch = Partial<Omit<FastRoaming, 'mobilityDomain'>> & {
  /** A new mobility domain; null removes the option (back to the SSID-derived default). */
  mobilityDomain?: string | null;
};

const bit = (b: boolean) => (b ? '1' : '0');

/**
 * uci changes for one network: only what differs from its effective value is written. FT sub-options are
 * written only while FT is (or is being) switched on; switching it off leaves them for later.
 */
export function roamingChanges(n: RoamingNetwork, p: RoamingPatch): UbusCall[] {
  const set: Record<string, string> = {};
  const calls: UbusCall[] = [];
  if (p.ft !== undefined && p.ft !== n.ft) set.ieee80211r = bit(p.ft);
  if (p.ft ?? n.ft) {
    if (typeof p.mobilityDomain === 'string') {
      const md = p.mobilityDomain.toLowerCase();
      if (!isMobilityDomain(md)) throw new Error(`roamingChanges: invalid mobility domain "${p.mobilityDomain}"`);
      if (md !== n.mobilityDomain) set.mobility_domain = md;
    } else if (p.mobilityDomain === null && n.mobilityDomain !== undefined) {
      calls.push(uci.delOption('wireless', n.section, 'mobility_domain'));
    }
    if (p.ftOverDs !== undefined && p.ftOverDs !== n.ftOverDs) set.ft_over_ds = bit(p.ftOverDs);
    if (p.ftPskGenerateLocal !== undefined && p.ftPskGenerateLocal !== n.ftPskGenerateLocal)
      set.ft_psk_generate_local = bit(p.ftPskGenerateLocal);
  }
  if (p.rrm !== undefined && p.rrm !== n.rrm) set.ieee80211k = bit(p.rrm);
  if (p.btm !== undefined && p.btm !== n.btm) set.bss_transition = bit(p.btm);
  return [...(Object.keys(set).length ? [uci.set('wireless', n.section, set)] : []), ...calls];
}
