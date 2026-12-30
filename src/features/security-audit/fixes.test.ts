import { DemoConnection } from '@/api/connection/demo/connection';
import type { Firewall, FirewallZone, TrafficRule } from '@/api/services/firewall';
import { applyAuditRepair, getAuditSnapshot, type AuditSnapshot } from '@/api/services/security-audit';
import type { WifiNetwork } from '@/api/services/wireless';
import { stageAndApply, uci } from '@/api/uci';

import { auditRouter } from './audit';
import { fixAvailability, mergeFixes, planAllFixes, planFix } from './fixes';

const zone = (section: string, name: string, input: string, masq = false): FirewallZone => ({
  section,
  name,
  networks: [name],
  input,
  output: 'ACCEPT',
  forward: 'REJECT',
  masq,
  mtuFix: masq,
});
const rule = (r: Partial<TrafficRule>): TrafficRule => ({
  section: 'r',
  name: 'r',
  protocols: ['tcp'],
  srcIp: [],
  destIp: [],
  target: 'ACCEPT',
  enabled: true,
  managed: false,
  extra: [],
  ...r,
});
const net = (n: Partial<WifiNetwork>): WifiNetwork => ({
  section: 'w',
  radio: 'radio0',
  ssid: 'Home',
  encryption: 'sae-mixed',
  hidden: false,
  disabled: false,
  network: ['lan'],
  mode: 'ap',
  up: true,
  ...n,
});
const firewall = (f: Partial<Firewall> = {}): Firewall => ({
  defaults: { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
  zones: [zone('lan_zone', 'lan', 'ACCEPT'), zone('wan_zone', 'wan', 'REJECT', true)],
  forwardings: [],
  forwards: [],
  rules: [rule({ section: 'ping', name: 'Allow-Ping', src: 'wan', protocols: ['icmp'] })],
  ...f,
});
const snapshot = (s: Partial<AuditSnapshot> = {}): AuditSnapshot => ({
  release: '25.12.0',
  firewall: firewall(),
  networks: [net({})],
  dropbear: [{ '.name': 'main', '.type': 'dropbear' }],
  upnp: false,
  upnpSections: [],
  clockOffsetSec: 3,
  ntp: { section: 'ntp', enabled: true },
  exposure: null,
  ...s,
});
const noKey = { appKeyInstalled: false };
const withKey = { appKeyInstalled: true };

describe('planFix', () => {
  it('upnp: turns miniupnpd off in uci and stops it', () => {
    const f = planFix('upnp', snapshot({ upnp: true, upnpSections: ['config'] }), noKey);
    expect(f).toMatchObject({
      changes: [uci.set('upnpd', 'config', { enabled: '0' })],
      stopServices: ['miniupnpd'],
      syncClock: false,
    });
  });

  it('wps: turns WPS off on the networks that have it, and only those', () => {
    const s = snapshot({
      networks: [
        net({ section: 'a', ssid: 'Home', wps: true }),
        net({ section: 'b', ssid: 'Guest' }),
        net({ section: 'c', ssid: 'Off', wps: true, disabled: true }),
      ],
    });
    const f = planFix('wps', s, noKey);
    expect(f?.changes).toEqual([uci.set('wireless', 'a', { wps_pushbutton: '0', wps_label: '0' })]);
    expect(f?.settings).toEqual([{ key: 'wps', params: { ssid: 'Home' } }]);
  });

  it('clock: syncs the clock, and turns NTP on when it is off', () => {
    expect(planFix('clock', snapshot({ clockOffsetSec: 3600 }), noKey)).toMatchObject({
      changes: [],
      syncClock: true,
    });
    const off = planFix('clock', snapshot({ clockOffsetSec: 3600, ntp: { section: 'ntp', enabled: false } }), noKey);
    expect(off?.changes).toEqual([uci.set('system', 'ntp', { enabled: '1' })]);
    expect(off?.settings.map((x) => x.key)).toEqual(['clock', 'ntp']);
  });

  it('wan-input-open: sets the internet zone input back to REJECT', () => {
    const s = snapshot({ firewall: firewall({ zones: [zone('lan_zone', 'lan', 'ACCEPT'), zone('z1', 'wan', 'ACCEPT')] }) });
    expect(planFix('wan-input-open', s, noKey)?.changes).toEqual([uci.set('firewall', 'z1', { input: 'REJECT' })]);
  });

  it('wan-service: turns off the rules that expose services, without deleting them', () => {
    const s = snapshot({
      firewall: firewall({
        rules: [
          rule({ section: 'ssh', name: 'Allow-SSH', src: 'wan', destPort: '22' }),
          rule({ section: 'web', name: 'Web', src: '*', destPort: '80 443' }),
          rule({ section: 'fwd', name: 'To LAN', src: 'wan', dest: 'lan', destPort: '22' }),
          rule({ section: 'dhcp', name: 'Allow-DHCP-Renew', src: 'wan', destPort: '68' }),
        ],
      }),
    });
    const f = planFix('wan-service', s, noKey);
    expect(f?.changes).toEqual([
      uci.set('firewall', 'ssh', { enabled: '0' }),
      uci.set('firewall', 'web', { enabled: '0' }),
    ]);
    expect(f?.changes.some((c) => c.method === 'delete')).toBe(false);
    expect(f?.settings[1]).toEqual({ key: 'ruleOff', params: { name: 'Web', services: 'HTTP (80), HTTPS (443)' } });
  });

  it('ssh-password: key-only login, but only once the app key is on the router', () => {
    const s = snapshot({
      dropbear: [
        { '.name': 'main', '.type': 'dropbear' },
        { '.name': 'spare', '.type': 'dropbear', enable: '0' },
      ],
    });
    expect(planFix('ssh-password', s, withKey)?.changes).toEqual([
      uci.set('dropbear', 'main', { PasswordAuth: 'off', RootPasswordAuth: 'off' }),
    ]);
    expect(planFix('ssh-password', s, noKey)).toBeNull();
    expect(planFix('ssh-password', s, { appKeyInstalled: null })).toBeNull();
    const finding = { id: 'ssh-password', level: 'danger', params: {} } as const;
    expect(fixAvailability(finding, s, noKey)).toEqual({ kind: 'needs-key' });
  });

  it('leaves the rest to their settings screens', () => {
    const s = snapshot();
    for (const id of ['wifi-open', 'wifi-weak', 'release-eol', 'port-forward'] as const) {
      expect(planFix(id, s, withKey)).toBeNull();
      expect(fixAvailability({ id, level: 'warn', params: {} }, s, withKey)).toEqual({ kind: 'none' });
    }
  });
});

describe('planAllFixes / mergeFixes', () => {
  it('collects every automatic fix into one apply', () => {
    const s = snapshot({
      firewall: firewall({ zones: [zone('z1', 'wan', 'ACCEPT', true)] }),
      upnp: true,
      upnpSections: ['config'],
      clockOffsetSec: -900,
    });
    const findings = auditRouter(s).findings;
    const fixes = planAllFixes(findings, s, noKey);
    expect(fixes.map((f) => f.id)).toEqual(['wan-input-open', 'upnp', 'clock']);
    const merged = mergeFixes(fixes);
    expect(merged.changes).toEqual([
      uci.set('firewall', 'z1', { input: 'REJECT' }),
      uci.set('upnpd', 'config', { enabled: '0' }),
    ]);
    expect(merged).toMatchObject({ stopServices: ['miniupnpd'], syncClock: true });
    expect(merged.touches).toEqual(['firewall', 'upnp', 'clock']);
  });
});

describe('fixing the demo router', () => {
  it('fixes everything it can and the score goes back up', async () => {
    let now = 1_800_000_000_000;
    const conn = new DemoConnection(2026, () => now, 0);
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const fast = { sleep: async () => {} };

    // Leave the demo router wide open first.
    const before = await getAuditSnapshot(conn);
    const wan = before.firewall!.zones.find((z) => z.name === 'wan')!;
    const ap = before.networks.find((n) => n.mode === 'ap' && !n.disabled)!;
    await stageAndApply(
      conn,
      [
        uci.set('firewall', wan.section, { input: 'ACCEPT' }),
        uci.add('firewall', 'rule', { name: 'Open-SSH', src: 'wan', dest_port: '22', proto: 'tcp', target: 'ACCEPT' }),
        uci.set('wireless', ap.section, { wps_pushbutton: '1' }),
      ],
      { mode: 'direct' },
    );
    await conn.call('luci', 'setLocaltime', { localtime: Math.floor(now / 1000) + 3600 });

    const open = await getAuditSnapshot(conn);
    const result = auditRouter(open);
    expect(result.findings.map((f) => f.id)).toEqual(
      expect.arrayContaining(['wan-input-open', 'wan-service', 'ssh-password', 'wps', 'upnp', 'clock']),
    );

    const fixes = planAllFixes(result.findings, open, withKey);
    expect(fixes.map((f) => f.id).sort()).toEqual(
      ['clock', 'ssh-password', 'upnp', 'wan-input-open', 'wan-service', 'wps'].sort(),
    );
    const outcome = await applyAuditRepair(conn, mergeFixes(fixes), { ...fast, phoneNowSec: () => now / 1000 });
    expect(outcome.status).not.toBe('rolled-back');
    now += 1000;

    const after = auditRouter(await getAuditSnapshot(conn));
    // The BitTorrent client's own DNAT rule stays: the checkup only points it out.
    expect(after.findings.map((f) => f.id)).toEqual(['kernel-only', 'port-forward']);
    expect(after.score).toBe(90);
    expect(after.score).toBeGreaterThan(result.score);
    expect((await conn.call<Record<string, { running?: boolean }>>('rc', 'list')).miniupnpd?.running).toBe(false);
  });
});
