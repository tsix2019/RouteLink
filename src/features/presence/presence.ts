import { normalizeMac } from '@/utils/mac';

/**
 * Arrival / leave notices for one device ("Xiaoming's phone is home"). With the plugin the router keeps
 * them (UCI `device` sections: `watch`, `arrive`, `leave`, `leave_after`) and pushes them itself; without
 * it the app's background check compares device lists (see comparePresence).
 */
export interface PresenceAlert {
  arrive: boolean;
  leave: boolean;
  /** Minutes unseen before the device counts as gone: a phone's Wi-Fi naps without leaving. */
  leaveAfter: number;
}

export const LEAVE_AFTER_CHOICES = [5, 10, 20, 30, 60] as const;
export const DEFAULT_LEAVE_AFTER = 10;
export const NO_ALERT: PresenceAlert = { arrive: false, leave: false, leaveAfter: DEFAULT_LEAVE_AFTER };

export const alertOn = (a: PresenceAlert | undefined): a is PresenceAlert => !!a && (a.arrive || a.leave);

/** What the background check remembers per watched device between runs. */
export interface PresenceMemory {
  home: boolean;
  /** First check that did not see it (epoch ms); cleared when it is back. */
  offlineSince?: number;
  /** Its name when last listed: a device that left is often not in the list any more. */
  name?: string;
}

export type PresenceNotice = { kind: 'arrive' | 'leave'; mac: string; name: string };

/**
 * Notices for one reading of the device list. A device seen for the first time only sets the state.
 * Leaving takes two readings: offline in one and still offline `leaveAfter` minutes later, so a phone
 * that dozed off exactly at a check does not leave. `devices` undefined (list unreadable) changes nothing.
 */
export function comparePresence(
  previous: Record<string, PresenceMemory> | undefined,
  devices: { mac: string; name: string; online?: boolean }[] | undefined,
  alerts: Record<string, PresenceAlert>,
  now: number,
): { notices: PresenceNotice[]; next: Record<string, PresenceMemory> } {
  const notices: PresenceNotice[] = [];
  const next: Record<string, PresenceMemory> = {};
  const byMac = new Map((devices ?? []).map((d) => [normalizeMac(d.mac) ?? d.mac.toUpperCase(), d]));
  for (const [mac, alert] of Object.entries(alerts)) {
    if (!alertOn(alert)) continue;
    const before = previous?.[mac];
    if (!devices) {
      if (before) next[mac] = before;
      continue;
    }
    const device = byMac.get(mac);
    const known = device?.name || before?.name;
    const name = known || mac;
    const keep = known ? { name: known } : {};
    if (device?.online) {
      if (before && !before.home && alert.arrive) notices.push({ kind: 'arrive', mac, name });
      next[mac] = { home: true, ...keep };
    } else if (!before) {
      next[mac] = { home: false, ...keep };
    } else if (!before.home) {
      next[mac] = { ...before, ...keep };
    } else if (before.offlineSince === undefined) {
      next[mac] = { home: true, offlineSince: now, ...keep };
    } else if (now - before.offlineSince >= alert.leaveAfter * 60_000) {
      if (alert.leave) notices.push({ kind: 'leave', mac, name });
      next[mac] = { home: false, ...keep };
    } else {
      next[mac] = { ...before, ...keep };
    }
  }
  return { notices, next };
}
