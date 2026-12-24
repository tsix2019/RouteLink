import type { Band } from '@/api/services/clients';
import {
  isPersonal,
  roamingChanges,
  type FastRoaming,
  type RoamingNetwork,
  type RoamingPatch,
  type RoamingStatus,
  type RoamingSupport,
} from '@/api/services/roaming';
import type { SyncStep } from '@/features/wireless/ssidSync';

/**
 * Fast roaming across a network group: every access point broadcasting an SSID has to agree on the
 * password, the encryption, 802.11r with the same mobility domain, and the FT key options, or clients
 * fall back to a full reconnect (or fail to roam at all). Pure: router statuses in, findings and plans out.
 */

export interface RouterRoaming {
  routerId: string;
  name: string;
  status?: RoamingStatus;
}

export interface RoamMember {
  routerId: string;
  routerName: string;
  band: Band;
  network: RoamingNetwork;
  support: RoamingSupport;
}

export type RoamIssue =
  | 'key-mismatch'
  | 'encryption-mismatch'
  | 'ft-partial'
  | 'md-mismatch'
  | 'ft-options-mismatch'
  | 'rrm-partial'
  | 'btm-partial'
  | 'ft-unsupported';

export type RoamState = 'on' | 'partial' | 'off';

export interface SsidGroup {
  ssid: string;
  members: RoamMember[];
  /** Routers the SSID is on. */
  routers: number;
  ft: RoamState;
  rrm: RoamState;
  btm: RoamState;
  issues: RoamIssue[];
}

const stateOf = (values: boolean[]): RoamState =>
  values.every(Boolean) ? 'on' : values.some(Boolean) ? 'partial' : 'off';
const distinct = <T>(values: T[]) => new Set(values).size;

/** Enabled access-point networks by SSID, across the group; an SSID on one interface only is left out. */
export function ssidGroups(routers: readonly RouterRoaming[]): SsidGroup[] {
  const bySsid = new Map<string, RoamMember[]>();
  for (const r of routers) {
    if (!r.status) continue;
    for (const n of r.status.networks) {
      if (n.disabled || !n.ssid) continue;
      const list = bySsid.get(n.ssid) ?? [];
      list.push({ routerId: r.routerId, routerName: r.name, band: n.band, network: n, support: r.status.support });
      bySsid.set(n.ssid, list);
    }
  }
  return [...bySsid.entries()]
    .filter(([, members]) => members.length > 1)
    .map(([ssid, members]) => groupOf(ssid, members))
    .sort((a, b) => b.routers - a.routers || a.ssid.localeCompare(b.ssid));
}

function groupOf(ssid: string, members: RoamMember[]): SsidGroup {
  const nets = members.map((m) => m.network);
  const ft = stateOf(nets.map((n) => n.ft));
  const issues: RoamIssue[] = [];
  if (distinct(nets.map((n) => n.encryption)) > 1) issues.push('encryption-mismatch');
  if (distinct(nets.filter((n) => isPersonal(n.encryption)).map((n) => n.key ?? '')) > 1) issues.push('key-mismatch');
  if (ft === 'partial') issues.push('ft-partial');
  const withFt = nets.filter((n) => n.ft);
  // Unset everywhere is fine: OpenWrt derives the same domain from the same SSID.
  if (withFt.length > 1 && distinct(withFt.map((n) => n.mobilityDomain ?? '')) > 1) issues.push('md-mismatch');
  if (
    withFt.length > 1 &&
    (distinct(withFt.map((n) => n.ftOverDs)) > 1 || distinct(withFt.map((n) => n.ftPskGenerateLocal)) > 1)
  )
    issues.push('ft-options-mismatch');
  const rrm = stateOf(nets.map((n) => n.rrm));
  const btm = stateOf(nets.map((n) => n.btm));
  if (rrm === 'partial') issues.push('rrm-partial');
  if (btm === 'partial') issues.push('btm-partial');
  if (members.some((m) => m.support.ft === false)) issues.push('ft-unsupported');
  return { ssid, members, routers: distinct(members.map((m) => m.routerId)), ft, rrm, btm, issues };
}

/** Issues the roaming options themselves can fix (password and encryption are aligned in the network form). */
export const ALIGNABLE: readonly RoamIssue[] = ['ft-partial', 'md-mismatch', 'ft-options-mismatch', 'rrm-partial', 'btm-partial'];

export type RoamTarget = Omit<FastRoaming, 'mobilityDomain'> & { mobilityDomain?: string };

const mostCommon = <T>(values: T[]): T | undefined => {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/**
 * What to set everywhere: 802.11r/k/v on, the mobility domain most of the FT members already use (none:
 * OpenWrt's SSID-derived default), over-the-air FT and local key derivation as OpenWrt does by default.
 * Without 802.11r support on one of the routers FT stays off; without hostapd on ubus k/v stay as they are.
 */
export function recommendedTarget(g: SsidGroup): RoamTarget {
  const withFt = g.members.filter((m) => m.network.ft).map((m) => m.network);
  const ftOk = !g.members.some((m) => m.support.ft === false);
  const kvOk = g.members.every((m) => m.support.hostapd || m.support.ft === true);
  return {
    ft: ftOk,
    mobilityDomain: mostCommon(withFt.flatMap((n) => (n.mobilityDomain ? [n.mobilityDomain] : []))),
    ftOverDs: false,
    ftPskGenerateLocal: g.members.every((m) => isPersonal(m.network.encryption)),
    rrm: kvOk || g.rrm === 'on',
    btm: kvOk || g.btm === 'on',
  };
}

/** The group's current settings as a form's starting point: the first FT member's, or the first member's. */
export function currentTarget(g: SsidGroup): RoamTarget {
  const n = (g.members.find((m) => m.network.ft) ?? g.members[0]).network;
  return {
    ft: g.ft === 'on',
    mobilityDomain: n.mobilityDomain,
    ftOverDs: n.ftOverDs,
    ftPskGenerateLocal: n.ftPskGenerateLocal,
    rrm: g.rrm === 'on',
    btm: g.btm === 'on',
  };
}

export const patchOf = (t: RoamTarget): RoamingPatch => ({
  ft: t.ft,
  mobilityDomain: t.mobilityDomain ? t.mobilityDomain : null,
  ftOverDs: t.ftOverDs,
  ftPskGenerateLocal: t.ftPskGenerateLocal,
  rrm: t.rrm,
  btm: t.btm,
});

/**
 * One safe apply per router that has something to change. The password and SSID stay the same, so a phone
 * on one of these networks rejoins by itself within the rollback window: every step uses rollback. The
 * router the phone is on goes last.
 */
export function alignPlan(g: SsidGroup, target: RoamTarget, phoneOn: (routerId: string, ifname?: string) => boolean): SyncStep[] {
  const patch = patchOf(target);
  const byRouter = new Map<string, { changes: SyncStep['changes']; sections: string[]; phone: boolean }>();
  for (const m of g.members) {
    const changes = roamingChanges(m.network, patch);
    if (!changes.length) continue;
    const step = byRouter.get(m.routerId) ?? { changes: [], sections: [], phone: false };
    step.changes.push(...changes);
    step.sections.push(m.network.section);
    step.phone ||= phoneOn(m.routerId, m.network.ifname);
    byRouter.set(m.routerId, step);
  }
  return [...byRouter.entries()]
    .sort((a, b) => Number(a[1].phone) - Number(b[1].phone))
    .map(([routerId, s]) => ({ routerId, changes: s.changes, sections: s.sections, mode: 'rollback' as const }));
}
