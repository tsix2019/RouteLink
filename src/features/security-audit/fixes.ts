import type { AuditRepair, AuditSnapshot } from '@/api/services/security-audit';
import { uci } from '@/api/uci';
import type { UbusCall } from '@/api/ubus/types';
import { fixChanges } from '@/features/wifi-tools/security';

import {
  exposingRules,
  openWanZones,
  passwordSshServers,
  serviceLabel,
  type Finding,
  type FindingId,
} from './audit';

/** One-tap fixes for the security checkup: the uci changes and the steps after them. Pure. */

export type FixableId = 'upnp' | 'wps' | 'clock' | 'wan-input-open' | 'wan-service' | 'ssh-password';

/** A setting the fix changes, listed in the confirmation (i18n key under `more:security.change`). */
export interface FixSetting {
  key: 'upnp' | 'wps' | 'clock' | 'ntp' | 'wanInput' | 'ruleOff' | 'sshKeyOnly';
  params?: Record<string, string>;
}

/** What restarts when the fix is applied, for the confirmation's consequences. */
export type FixTouches = 'firewall' | 'wireless' | 'ssh' | 'upnp' | 'clock';

export interface AuditFix extends AuditRepair {
  id: FixableId;
  settings: FixSetting[];
  touches: FixTouches[];
}

export interface FixContext {
  /** The app's SSH key is in the router's authorized_keys; null when unknown. */
  appKeyInstalled: boolean | null;
}

/** How a finding can be fixed here: automatically, after installing the app's SSH key, or not at all. */
export type FixAvailability = { kind: 'auto'; fix: AuditFix } | { kind: 'needs-key' } | { kind: 'none' };

const fix = (id: FixableId, p: Partial<AuditFix>): AuditFix => ({
  id,
  settings: [],
  touches: [],
  changes: [],
  stopServices: [],
  syncClock: false,
  ...p,
});

/** The fix for one finding, or null when the snapshot holds nothing left to change. */
export function planFix(id: FindingId, s: AuditSnapshot, ctx: FixContext): AuditFix | null {
  switch (id) {
    case 'upnp': {
      if (!s.upnpSections.length) return null;
      return fix(id, {
        changes: s.upnpSections.map((section) => uci.set('upnpd', section, { enabled: '0' })),
        stopServices: ['miniupnpd'],
        settings: [{ key: 'upnp' }],
        touches: ['upnp'],
      });
    }
    case 'wps': {
      const nets = s.networks.filter((n) => !n.disabled && n.mode === 'ap' && n.wps);
      const changes = nets.flatMap((n) => fixChanges(n, ['disable-wps']));
      if (!changes.length) return null;
      return fix(id, {
        changes,
        settings: nets.map((n) => ({ key: 'wps', params: { ssid: n.ssid || n.section } })),
        touches: ['wireless'],
      });
    }
    case 'clock': {
      if (s.clockOffsetSec === null) return null;
      const ntpOff = s.ntp && !s.ntp.enabled && s.ntp.section ? s.ntp.section : null;
      return fix(id, {
        changes: ntpOff ? [uci.set('system', ntpOff, { enabled: '1' })] : [],
        syncClock: true,
        settings: [{ key: 'clock' }, ...(ntpOff ? [{ key: 'ntp' as const }] : [])],
        touches: ['clock'],
      });
    }
    case 'wan-input-open': {
      const zones = s.firewall ? openWanZones(s.firewall) : [];
      if (!zones.length) return null;
      return fix(id, {
        changes: zones.map((z) => uci.set('firewall', z.section, { input: 'REJECT' })),
        settings: zones.map((z) => ({ key: 'wanInput', params: { zone: z.name } })),
        touches: ['firewall'],
      });
    }
    case 'wan-service': {
      const hits = s.firewall ? exposingRules(s.firewall) : [];
      if (!hits.length) return null;
      return fix(id, {
        // Turned off, not deleted: the rule is still there to turn back on.
        changes: hits.map((h) => uci.set('firewall', h.rule.section, { enabled: '0' })),
        settings: hits.map((h) => ({
          key: 'ruleOff',
          params: { name: h.rule.name || h.rule.section, services: h.ports.map(serviceLabel).join(', ') },
        })),
        touches: ['firewall'],
      });
    }
    case 'ssh-password': {
      // Without the app's key, key-only login would lock the user out.
      if (ctx.appKeyInstalled !== true || !s.dropbear) return null;
      const servers = passwordSshServers(s.dropbear);
      if (!servers.length) return null;
      return fix(id, {
        changes: servers.map((d) => uci.set('dropbear', d['.name'], { PasswordAuth: 'off', RootPasswordAuth: 'off' })),
        settings: [{ key: 'sshKeyOnly' }],
        touches: ['ssh'],
      });
    }
    default:
      return null;
  }
}

export function fixAvailability(f: Finding, s: AuditSnapshot, ctx: FixContext): FixAvailability {
  const planned = planFix(f.id, s, ctx);
  if (planned) return { kind: 'auto', fix: planned };
  if (f.id === 'ssh-password' && ctx.appKeyInstalled !== true) return { kind: 'needs-key' };
  return { kind: 'none' };
}

/** Every automatic fix for the findings, in the findings' order (worst first). */
export function planAllFixes(findings: Finding[], s: AuditSnapshot, ctx: FixContext): AuditFix[] {
  return findings.flatMap((f) => {
    const a = fixAvailability(f, s, ctx);
    return a.kind === 'auto' ? [a.fix] : [];
  });
}

/** Several fixes as one safe apply: one rollback window for all of their uci changes. */
export function mergeFixes(fixes: AuditFix[]): AuditRepair & { settings: FixSetting[]; touches: FixTouches[] } {
  const changes: UbusCall[] = fixes.flatMap((f) => f.changes);
  return {
    changes,
    stopServices: [...new Set(fixes.flatMap((f) => f.stopServices))],
    syncClock: fixes.some((f) => f.syncClock),
    settings: fixes.flatMap((f) => f.settings),
    touches: [...new Set(fixes.flatMap((f) => f.touches))],
  };
}
