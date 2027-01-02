import { canRevoke, type Exposure, type ExposureEntry, type UpnpLease } from '@/api/services/exposure';

/** How the "Open to the internet" list shows an entry. Pure. */

export type EntryTarget = { kind: 'router' } | { kind: 'zone'; zone: string } | { kind: 'host'; ip: string };

export function entryTarget(e: ExposureEntry): EntryTarget {
  if (e.target === 'router') return { kind: 'router' };
  if (e.target.startsWith('zone:')) return { kind: 'zone', zone: e.target.slice('zone:'.length) };
  return { kind: 'host', ip: e.target };
}

/** "TCP 8443 → NAS:443"; the inside port only where it differs from the outside one. */
export const entryTitle = (e: ExposureEntry, target: string) =>
  `${e.proto.toUpperCase()} ${e.extPort} → ${target}${e.intPort !== e.extPort ? `:${e.intPort}` : ''}`;

/** OpenWrt's default rules (DHCP renewal and the like) are only counted. */
export function visibleEntries(x: Exposure): { shown: ExposureEntry[]; builtin: number } {
  const shown = x.entries.filter((e) => !e.builtin);
  return { shown, builtin: x.entries.length - shown.length };
}

/** The editor of the port forward or traffic rule an entry comes from. */
export function editHref(e: ExposureEntry): string | null {
  if (e.origin !== 'firewall' || !e.section || e.state === 'kernel-only') return null;
  return `/network/edit/${e.kind === 'forward' ? 'forward' : 'rule'}?section=${encodeURIComponent(e.section)}`;
}

/** The UPnP lease an entry's Revoke button removes; null where revoking could hit another mapping. */
export const revocableLease = (e: ExposureEntry): UpnpLease | null => (e.lease && canRevoke(e.lease) ? e.lease : null);
