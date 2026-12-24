import type { RouterConnection } from '@/api/connection/types';
import { stageAndApply, uci, type UciSection } from '@/api/uci';
import type { UbusCall } from '@/api/ubus/types';
import { DEFAULT_LEAVE_AFTER, type PresenceAlert } from '@/features/presence/presence';
import { normalizeMac } from '@/utils/mac';

/**
 * Trust list (design §17.3, plan P2 §0.7). With the plugin: `config device` sections of the gateway's
 * UCI `routelink` (unnamed; `mac`, `trusted`, `watch` and what watching reports: `arrive`, `leave`,
 * `leave_after` seconds), shared with LuCI and push notices. Without it:
 * the app's own list (state/trust.ts).
 */

export interface DeviceMark {
  mac: string;
  trusted: boolean;
  /** Push a notice when it comes and goes (plugin only). */
  watch: boolean;
  /** What watching reports (routelinkd: both unless turned off; none while not watched). */
  presence: PresenceAlert;
  /** UCI section, when stored on the router. */
  section?: string;
}

const flag = (v: unknown, d = false) => (v === undefined ? d : v === '1' || v === 'true' || v === 'yes' || v === 'on');

/** As routelinkd reads it: leave_after in seconds, at least the 3 minutes of its offline timeout. */
function presenceOf(s: UciSection): PresenceAlert {
  const watch = flag(s.watch);
  const seconds = Number.parseInt(String(s.leave_after ?? ''), 10);
  return {
    arrive: watch && flag(s.arrive, true),
    leave: watch && flag(s.leave, true),
    leaveAfter: Number.isFinite(seconds) ? Math.max(3, Math.round(seconds / 60)) : DEFAULT_LEAVE_AFTER,
  };
}

const samePresence = (a: PresenceAlert, b: PresenceAlert) =>
  a.arrive === b.arrive && a.leave === b.leave && (!(a.arrive || a.leave) || a.leaveAfter === b.leaveAfter);

/** UCI values of the flags; what watching reports only while watched. */
function values(trusted: boolean, watch: boolean, p: PresenceAlert): Record<string, string> {
  return {
    trusted: trusted ? '1' : '0',
    watch: watch ? '1' : '0',
    ...(watch
      ? { arrive: p.arrive ? '1' : '0', leave: p.leave ? '1' : '0', leave_after: String(p.leaveAfter * 60) }
      : {}),
  };
}

export function parseDeviceMarks(values: Record<string, UciSection>): DeviceMark[] {
  const byMac = new Map<string, DeviceMark>();
  const sections = Object.values(values)
    .filter((s) => s['.type'] === 'device')
    .sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));
  for (const s of sections) {
    const mac = normalizeMac(String(s.mac ?? ''));
    // Later sections for the same MAC win, as in the daemon.
    if (mac)
      byMac.set(mac, {
        mac,
        trusted: flag(s.trusted),
        watch: flag(s.watch),
        presence: presenceOf(s),
        section: s['.name'],
      });
  }
  return [...byMac.values()];
}

export interface MarkUpdate {
  mac: string;
  trusted?: boolean;
  /** Arrival / leave notices; watching is on while either is. */
  presence?: PresenceAlert;
}

const OFF: PresenceAlert = { arrive: false, leave: false, leaveAfter: DEFAULT_LEAVE_AFTER };

/** uci calls turning `current` into `current` + `updates`; sections with neither flag left are deleted. */
export function markChanges(current: DeviceMark[], updates: MarkUpdate[]): UbusCall[] {
  const byMac = new Map(current.map((m) => [m.mac, m]));
  const calls: UbusCall[] = [];
  for (const u of updates) {
    const mac = normalizeMac(u.mac);
    if (!mac) continue;
    const old = byMac.get(mac);
    const trusted = u.trusted ?? old?.trusted ?? false;
    const presence = u.presence ?? old?.presence ?? OFF;
    // Only a presence update turns watching on or off (LuCI may watch with both reports off).
    const watch = u.presence ? presence.arrive || presence.leave : (old?.watch ?? false);
    if (old && old.trusted === trusted && old.watch === watch && samePresence(old.presence, presence)) continue;
    if (!old && !trusted && !watch) continue;
    if (old?.section) {
      calls.push(
        trusted || watch
          ? uci.set('routelink', old.section, values(trusted, watch, presence))
          : uci.del('routelink', old.section),
      );
    } else {
      calls.push(uci.add('routelink', 'device', { mac, ...values(trusted, watch, presence) }));
    }
    byMac.set(mac, { mac, trusted, watch, presence, section: old?.section });
  }
  return calls;
}

export async function getDeviceMarks(conn: RouterConnection): Promise<DeviceMark[]> {
  return parseDeviceMarks(await uci.get(conn, 'routelink'));
}

/** Writes the marks and applies without rollback (design §7.2): nothing here can cut the phone off. */
export async function setDeviceMarks(conn: RouterConnection, updates: MarkUpdate[]): Promise<void> {
  const changes = markChanges(await getDeviceMarks(conn), updates);
  if (changes.length) await stageAndApply(conn, changes, { mode: 'direct' });
}

/** The local list's devices the router does not trust yet (moved over once the plugin is installed). */
export function migrationUpdates(local: string[], router: DeviceMark[]): MarkUpdate[] {
  const trusted = new Set(router.filter((m) => m.trusted).map((m) => m.mac));
  return local.filter((mac) => !trusted.has(mac)).map((mac) => ({ mac, trusted: true }));
}
