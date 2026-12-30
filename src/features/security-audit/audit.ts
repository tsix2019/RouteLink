import type { Exposure, ExposureEntry } from '@/api/services/exposure';
import type { AuditSnapshot } from '@/api/services/security-audit';
import { parsePortRange, wanZoneNames, type Firewall, type FirewallZone, type TrafficRule } from '@/api/services/firewall';
import type { UciSection } from '@/api/uci';
import { rateEncryption } from '@/features/wifi-tools/security';

/** Router security checkup: what a home router is most often left open to, from read-only config. */

export type FindingLevel = 'danger' | 'warn' | 'info';

export type FindingId =
  | 'wan-input-open'
  | 'wan-service'
  | 'ssh-password'
  | 'wifi-open'
  | 'wifi-weak'
  | 'wps'
  | 'upnp'
  | 'port-forward'
  | 'release-eol'
  | 'clock'
  | 'kernel-only';

export type FixRoute = '/network/firewall' | '/wireless/tools/security' | '/more/timezone' | '/more/firmware';

/** Interpolation values for a finding's text. */
export type FindingParams = Partial<
  Record<'zones' | 'services' | 'ssids' | 'n' | 'list' | 'release' | 'minutes', string>
>;

export interface Finding {
  id: FindingId;
  level: FindingLevel;
  /** Interpolation values for the finding's text (SSIDs, ports, counts, …). */
  params: FindingParams;
  fix?: FixRoute;
}

export interface AuditResult {
  score: number;
  findings: Finding[];
  /** How many checks ran (parts the router could not answer are skipped). */
  checked: number;
}

/** Router services worth keeping off the internet, by port. */
const SENSITIVE: Record<number, string> = { 22: 'SSH', 23: 'Telnet', 53: 'DNS', 80: 'HTTP', 443: 'HTTPS' };
/** Releases without security updates; the newest of them is a warning, older ones are worse. */
const LAST_EOL = 23.05;
const CLOCK_TOLERANCE_SEC = 300;

const releaseNumber = (release: string) => {
  const m = /^(\d+)\.(\d+)/.exec(release);
  return m ? Number(m[1]) + Number(m[2]) / 100 : null;
};

/** Sensitive ports a `rule` destPort ("22", "80 443", "20-30") covers. */
function sensitivePorts(destPort: string | undefined): number[] {
  if (!destPort) return [];
  const hits = new Set<number>();
  for (const part of destPort.split(/\s+/)) {
    const range = parsePortRange(part);
    if (!range) continue;
    for (const port of Object.keys(SENSITIVE).map(Number)) if (port >= range[0] && port <= range[1]) hits.add(port);
  }
  return [...hits];
}

/** Internet-facing zones whose input policy lets everything in to the router. */
export const openWanZones = (fw: Firewall): FirewallZone[] => {
  const wan = wanZoneNames(fw);
  return fw.zones.filter((z) => wan.has(z.name) && z.input.toUpperCase() === 'ACCEPT');
};

/** Enabled rules that let the internet reach a sensitive service on the router, with the ports each opens. */
export function exposingRules(fw: Firewall): { rule: TrafficRule; ports: number[] }[] {
  const wan = wanZoneNames(fw);
  const hits: { rule: TrafficRule; ports: number[] }[] = [];
  for (const r of fw.rules) {
    const fromWan = r.src === '*' || (r.src !== undefined && wan.has(r.src));
    // No dest: traffic to the router itself, where these services run.
    if (!r.enabled || !fromWan || r.dest !== undefined || r.target.toUpperCase() !== 'ACCEPT') continue;
    const ports = sensitivePorts(r.destPort);
    if (ports.length) hits.push({ rule: r, ports: ports.sort((a, b) => a - b) });
  }
  return hits;
}

export const serviceLabel = (port: number) => `${SENSITIVE[port]} (${port})`;

/** dropbear instances that are on and accept passwords (its defaults: PasswordAuth and RootPasswordAuth on). */
/**
 * Ways in the live firewall has and the settings don't: another program added them. UPnP mappings
 * without a lease file entry and OpenWrt's defaults are left out.
 */
export const unmanagedEntries = (e: Exposure): ExposureEntry[] =>
  e.entries.filter((x) => x.state === 'kernel-only' && x.origin !== 'upnp' && !x.builtin);

export const passwordSshServers = (dropbear: UciSection[]) =>
  dropbear.filter(
    (d) =>
      d['.type'] === 'dropbear' &&
      d.enable !== '0' &&
      d.PasswordAuth !== 'off' &&
      d.PasswordAuth !== '0' &&
      d.RootPasswordAuth !== 'off',
  );

const LEVEL_COST: Record<FindingLevel, number> = { danger: 30, warn: 10, info: 0 };
const LEVEL_ORDER: Record<FindingLevel, number> = { danger: 0, warn: 1, info: 2 };

export function auditRouter(s: AuditSnapshot): AuditResult {
  const findings: Finding[] = [];
  let checked = 0;

  let sshExposed = false;
  if (s.firewall) {
    checked += 3;
    const fw = s.firewall;
    const wan = wanZoneNames(fw);
    const openZones = openWanZones(fw);
    if (openZones.length) {
      sshExposed = true;
      findings.push({
        id: 'wan-input-open',
        level: 'danger',
        params: { zones: openZones.map((z) => z.name).join(', ') },
        fix: '/network/firewall',
      });
    }

    const exposed = new Set(exposingRules(fw).flatMap((h) => h.ports));
    if (exposed.has(22)) sshExposed = true;
    if (exposed.size) {
      const ports = [...exposed].sort((a, b) => a - b);
      findings.push({
        id: 'wan-service',
        level: 'danger',
        params: { services: ports.map(serviceLabel).join(', ') },
        fix: '/network/firewall',
      });
    }

    const forwards = fw.forwards.filter((f) => f.enabled && wan.has(f.srcZone));
    if (forwards.length) {
      findings.push({
        id: 'port-forward',
        level: 'info',
        params: {
          n: String(forwards.length),
          list: forwards.map((f) => `${f.externalPort} → ${f.internalIp}`).join(', '),
        },
        fix: '/network/firewall',
      });
    }
  }

  if (s.dropbear && sshExposed) {
    checked += 1;
    if (passwordSshServers(s.dropbear).length) {
      findings.push({ id: 'ssh-password', level: 'danger', params: {} });
    }
  }

  const aps = s.networks.filter((n) => !n.disabled && n.mode === 'ap');
  if (aps.length) {
    checked += 2;
    const open = aps.filter((n) => rateEncryption(n.encryption, n.ieee80211w) === 'danger');
    const weak = aps.filter((n) => rateEncryption(n.encryption, n.ieee80211w) === 'low');
    const ssids = (list: typeof aps) => [...new Set(list.map((n) => n.ssid))].join(', ');
    if (open.length) {
      findings.push({
        id: 'wifi-open',
        level: 'danger',
        params: { ssids: ssids(open) },
        fix: '/wireless/tools/security',
      });
    }
    if (weak.length) {
      findings.push({
        id: 'wifi-weak',
        level: 'warn',
        params: { ssids: ssids(weak) },
        fix: '/wireless/tools/security',
      });
    }
    const wps = aps.filter((n) => n.wps);
    if (wps.length) {
      findings.push({ id: 'wps', level: 'warn', params: { ssids: ssids(wps) }, fix: '/wireless/tools/security' });
    }
  }

  if (s.upnp !== null) {
    checked += 1;
    if (s.upnp) findings.push({ id: 'upnp', level: 'warn', params: {} });
  }
  if (s.exposure?.kernelChecked) {
    checked += 1;
    const unmanaged = unmanagedEntries(s.exposure);
    if (unmanaged.length) {
      findings.push({
        id: 'kernel-only',
        level: 'warn',
        params: {
          n: String(unmanaged.length),
          list: [...new Set(unmanaged.map((e) => `${e.proto.toUpperCase()} ${e.extPort}`))].join(', '),
        },
      });
    }
  }

  const release = releaseNumber(s.release);
  if (release !== null) {
    checked += 1;
    if (release <= LAST_EOL) {
      findings.push({
        id: 'release-eol',
        level: release < LAST_EOL ? 'danger' : 'warn',
        params: { release: s.release },
        fix: '/more/firmware',
      });
    }
  }

  if (s.clockOffsetSec !== null) {
    checked += 1;
    const off = Math.abs(s.clockOffsetSec);
    if (off > CLOCK_TOLERANCE_SEC) {
      findings.push({
        id: 'clock',
        level: 'warn',
        params: { minutes: String(Math.round(off / 60)) },
        fix: '/more/timezone',
      });
    }
  }

  findings.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  const score = Math.max(0, 100 - findings.reduce((sum, f) => sum + LEVEL_COST[f.level], 0));
  return { score, findings, checked };
}
