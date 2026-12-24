import type { RouterConnection } from '../connection/types';
import type { UbusResult } from '../ubus/types';
import type { UciSection } from '../uci';
import { parseFirewall, type Firewall } from './firewall';
import { getTimeSettings } from './system-settings';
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
  /** Router clock minus the phone's, in seconds. */
  clockOffsetSec: number | null;
}

const sections = (r: UbusResult): UciSection[] | null =>
  r.ok ? Object.values((r.data as { values?: Record<string, UciSection> }).values ?? {}) : null;

/** Read-only: firewall, Wi-Fi, SSH and UPnP config, the release and the clock. */
export async function getAuditSnapshot(conn: RouterConnection): Promise<AuditSnapshot> {
  const [board, firewall, dropbear, upnpd] = await conn.batch([
    { object: 'system', method: 'board' },
    { object: 'uci', method: 'get', params: { config: 'firewall' } },
    { object: 'uci', method: 'get', params: { config: 'dropbear' } },
    { object: 'uci', method: 'get', params: { config: 'upnpd' } },
  ]);
  const [radios, time] = await Promise.all([getRadios(conn).catch(() => []), getTimeSettings(conn).catch(() => null)]);
  const fw = sections(firewall);
  const upnp = sections(upnpd);
  return {
    release: board.ok ? ((board.data as { release?: { version?: string } }).release?.version ?? '') : '',
    firewall:
      fw && firewall.ok ? parseFirewall((firewall.data as { values: Record<string, UciSection> }).values) : null,
    networks: radios.flatMap((r) => r.networks),
    dropbear: sections(dropbear),
    upnp: upnp ? upnp.some((s) => s['.type'] === 'upnpd' && s.enabled === '1') : null,
    clockOffsetSec: time ? time.offsetSec : null,
  };
}
