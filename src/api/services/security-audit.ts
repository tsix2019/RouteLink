import type { RouterConnection } from '../connection/types';
import type { UbusCall, UbusResult } from '../ubus/types';
import { stageAndApply, type ApplyOptions, type ApplyOutcome, type UciSection } from '../uci';
import { getExposure, type Exposure } from './exposure';
import { parseFirewall, type Firewall } from './firewall';
import { serviceAction } from './services';
import { getTimeSettings, syncRouterClock } from './system-settings';
import { getRadios, type WifiNetwork } from './wireless';

/** Everything the security checkup looks at, read in one go; parts a router cannot answer are null. */
export interface AuditSnapshot {
  /** "24.10.8", "25.12-SNAPSHOT", … */
  release: string;
  firewall: Firewall | null;
  networks: WifiNetwork[];
  dropbear: UciSection[] | null;
  /** miniupnpd enabled; null when it is not installed. */
  upnp: boolean | null;
  /** The miniupnpd sections that are on (what the fix turns off). */
  upnpSections: string[];
  /** Router clock minus the phone's, in seconds. */
  clockOffsetSec: number | null;
  /** NTP client state; null when the clock could not be read. */
  ntp: { section: string | null; enabled: boolean } | null;
  /** Ways in from the internet (settings, UPnP, live ruleset); null when the firewall could not be read. */
  exposure: Exposure | null;
}

const sections = (r: UbusResult): UciSection[] | null =>
  r.ok ? Object.values((r.data as { values?: Record<string, UciSection> }).values ?? {}) : null;

const upnpOn = (s: UciSection) => s['.type'] === 'upnpd' && s.enabled === '1';

/** Read-only: firewall, Wi-Fi, SSH and UPnP config, what is open to the internet, the release and the clock. */
export async function getAuditSnapshot(conn: RouterConnection): Promise<AuditSnapshot> {
  const [board, firewall, dropbear, upnpd] = await conn.batch([
    { object: 'system', method: 'board' },
    { object: 'uci', method: 'get', params: { config: 'firewall' } },
    { object: 'uci', method: 'get', params: { config: 'dropbear' } },
    { object: 'uci', method: 'get', params: { config: 'upnpd' } },
  ]);
  const fw = sections(firewall);
  const upnp = sections(upnpd);
  const parsedFirewall =
    fw && firewall.ok ? parseFirewall((firewall.data as { values: Record<string, UciSection> }).values) : null;
  const [radios, time, exposure] = await Promise.all([
    getRadios(conn).catch(() => []),
    getTimeSettings(conn).catch(() => null),
    parsedFirewall
      ? getExposure(conn, { firewall: parsedFirewall, upnpd: upnp }).catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    release: board.ok ? ((board.data as { release?: { version?: string } }).release?.version ?? '') : '',
    firewall: parsedFirewall,
    networks: radios.flatMap((r) => r.networks),
    dropbear: sections(dropbear),
    upnp: upnp ? upnp.some(upnpOn) : null,
    upnpSections: (upnp ?? []).filter(upnpOn).map((s) => s['.name']),
    clockOffsetSec: time ? time.offsetSec : null,
    ntp: time ? { section: time.ntpSection, enabled: time.ntp } : null,
    exposure,
  };
}

/** The checkup's one-tap fixes as the router sees them. */
export interface AuditRepair {
  /** uci changes, applied together with apply-and-confirm. */
  changes: UbusCall[];
  /** Init scripts to stop once the changes hold. */
  stopServices: string[];
  /** Set the router clock to the phone's. */
  syncClock: boolean;
}

/**
 * Applies the fixes: the uci changes in one rollback window (the router undoes them after 90 s if the app
 * cannot reach it any more, e.g. a firewall change that cut it off), then the service stops and the clock
 * sync. Nothing after the changes runs when they were rolled back.
 */
export async function applyAuditRepair(
  conn: RouterConnection,
  r: AuditRepair,
  o: Partial<ApplyOptions> & { phoneNowSec?: () => number } = {},
): Promise<ApplyOutcome> {
  const { phoneNowSec, ...apply } = o;
  let outcome: ApplyOutcome = { status: 'applied' };
  if (r.changes.length) {
    outcome = await stageAndApply(conn, r.changes, { mode: 'rollback', ...apply });
    if (outcome.status === 'rolled-back') return outcome;
  }
  for (const name of r.stopServices) await serviceAction(conn, name, 'stop');
  if (r.syncClock) await syncRouterClock(conn, phoneNowSec?.());
  return outcome;
}
