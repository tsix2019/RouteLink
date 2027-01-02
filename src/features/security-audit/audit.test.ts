import { DemoConnection } from '@/api/connection/demo/connection';
import type { Exposure, ExposureEntry } from '@/api/services/exposure';
import type { Firewall, FirewallZone, PortForward, TrafficRule } from '@/api/services/firewall';
import { getAuditSnapshot, type AuditSnapshot } from '@/api/services/security-audit';
import type { WifiNetwork } from '@/api/services/wireless';

import { auditRouter } from './audit';

const zone = (name: string, input: string, masq = false): FirewallZone => ({
  section: name,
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
const forward = (f: Partial<PortForward>): PortForward => ({
  section: 'f',
  name: 'f',
  protocols: ['tcp'],
  srcZone: 'wan',
  externalPort: '8443',
  destZone: 'lan',
  internalIp: '192.168.1.10',
  enabled: true,
  extra: [],
  ...f,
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
  zones: [zone('lan', 'ACCEPT'), zone('wan', 'REJECT', true)],
  forwardings: [],
  forwards: [],
  rules: [
    // OpenWrt's defaults: none of them exposes a service.
    rule({ name: 'Allow-DHCP-Renew', src: 'wan', protocols: ['udp'], destPort: '68' }),
    rule({ name: 'Allow-Ping', src: 'wan', protocols: ['icmp'] }),
  ],
  ...f,
});
const snapshot = (s: Partial<AuditSnapshot> = {}): AuditSnapshot => ({
  release: '25.12.0',
  firewall: firewall(),
  networks: [net({})],
  dropbear: [{ '.name': 'd', '.type': 'dropbear' }],
  upnp: false,
  upnpSections: [],
  clockOffsetSec: 3,
  ntp: { section: 'ntp', enabled: true },
  exposure: null,
  ...s,
});
const ids = (s: AuditSnapshot) => auditRouter(s).findings.map((f) => f.id);

describe('auditRouter', () => {
  it('finds nothing on a default, up-to-date router', () => {
    expect(auditRouter(snapshot())).toMatchObject({ score: 100, findings: [] });
  });

  it('flags a WAN zone that accepts input, and then SSH with passwords', () => {
    const s = snapshot({ firewall: firewall({ zones: [zone('lan', 'ACCEPT'), zone('wan', 'ACCEPT', true)] }) });
    expect(ids(s)).toEqual(['wan-input-open', 'ssh-password']);
    expect(auditRouter(s).findings[0].params).toEqual({ zones: 'wan' });
  });

  it('names the services that rules open to the internet, ranges included', () => {
    const s = snapshot({
      firewall: firewall({ rules: [rule({ src: 'wan', destPort: '20-23' }), rule({ src: '*', destPort: '443' })] }),
    });
    const f = auditRouter(s).findings;
    expect(f.map((x) => x.id)).toEqual(['wan-service', 'ssh-password']);
    expect(f[0].params.services).toBe('SSH (22), Telnet (23), HTTPS (443)');
  });

  it('ignores rules that are off, forward traffic on, or reject', () => {
    const s = snapshot({
      firewall: firewall({
        rules: [
          rule({ src: 'wan', destPort: '22', enabled: false }),
          rule({ src: 'wan', dest: 'lan', destPort: '22' }),
          rule({ src: 'wan', destPort: '80', target: 'REJECT' }),
          rule({ src: 'lan', destPort: '22' }),
        ],
      }),
    });
    expect(ids(s)).toEqual([]);
  });

  it('does not flag SSH when only key login is allowed', () => {
    const s = snapshot({
      firewall: firewall({ rules: [rule({ src: 'wan', destPort: '22' })] }),
      dropbear: [{ '.name': 'd', '.type': 'dropbear', PasswordAuth: 'off' }],
    });
    expect(ids(s)).toEqual(['wan-service']);
  });

  it('lists port forwards as a note that costs no points', () => {
    const r = auditRouter(snapshot({ firewall: firewall({ forwards: [forward({}), forward({ enabled: false })] }) }));
    expect(r.score).toBe(100);
    expect(r.findings).toEqual([
      { id: 'port-forward', level: 'info', params: { n: '1', list: '8443 → 192.168.1.10' }, fix: '/network/firewall' },
    ]);
  });

  it('rates Wi-Fi: open and WEP are high risk, TKIP-era weak, WPS a warning; disabled networks are skipped', () => {
    const s = snapshot({
      networks: [
        net({ ssid: 'Open', encryption: 'none' }),
        net({ ssid: 'Old', encryption: 'psk-mixed+tkip+ccmp' }),
        net({ ssid: 'Home', wps: true }),
        net({ ssid: 'Off', encryption: 'none', disabled: true }),
        net({ ssid: 'Uplink', encryption: 'none', mode: 'sta' }),
      ],
    });
    const f = auditRouter(s).findings;
    expect(f.map((x) => [x.id, x.params.ssids])).toEqual([
      ['wifi-open', 'Open'],
      ['wifi-weak', 'Old'],
      ['wps', 'Home'],
    ]);
    expect(auditRouter(s).score).toBe(100 - 30 - 10 - 10);
  });

  it('flags UPnP, end-of-life releases and a wrong clock', () => {
    expect(ids(snapshot({ upnp: true }))).toEqual(['upnp']);
    expect(auditRouter(snapshot({ release: '23.05.6' })).findings[0]).toMatchObject({
      id: 'release-eol',
      level: 'warn',
    });
    expect(auditRouter(snapshot({ release: '22.03.7' })).findings[0]).toMatchObject({
      id: 'release-eol',
      level: 'danger',
    });
    expect(ids(snapshot({ release: '25.12-SNAPSHOT' }))).toEqual([]);
    expect(auditRouter(snapshot({ clockOffsetSec: -3600 })).findings[0]).toMatchObject({
      id: 'clock',
      params: { minutes: '60' },
    });
  });

  it('warns about ways in that the live firewall has and the settings do not', () => {
    const entry = (e: Partial<ExposureEntry>): ExposureEntry => ({
      key: 'k',
      kind: 'forward',
      proto: 'tcp',
      extPort: '51413',
      target: '192.0.2.20',
      intPort: '51413',
      restricted: false,
      state: 'kernel-only',
      origin: 'other',
      builtin: false,
      ...e,
    });
    const exposure = (entries: ExposureEntry[], kernelChecked = true): Exposure => ({
      entries,
      kernelChecked,
      upnpEnabled: false,
    });
    const r = auditRouter(
      snapshot({
        exposure: exposure([
          entry({}),
          entry({ key: 'k2', proto: 'udp' }),
          // a UPnP mapping without a lease file entry and a consistent forward: no warning
          entry({ key: 'u', kind: 'upnp', origin: 'upnp' }),
          entry({ key: 'c', state: 'consistent', origin: 'firewall' }),
        ]),
      }),
    );
    expect(r.findings).toEqual([{ id: 'kernel-only', level: 'warn', params: { n: '2', list: 'TCP 51413, UDP 51413' } }]);
    expect(r.score).toBe(90);
    // Nothing to compare against: no finding, and the check does not count.
    const unchecked = auditRouter(snapshot({ exposure: exposure([entry({ state: 'unchecked' })], false) }));
    expect(unchecked.findings).toEqual([]);
    expect(unchecked.checked).toBe(auditRouter(snapshot()).checked);
  });

  it('skips what the router could not answer', () => {
    const r = auditRouter(
      snapshot({ firewall: null, networks: [], dropbear: null, upnp: null, release: '', clockOffsetSec: null }),
    );
    expect(r).toEqual({ score: 100, findings: [], checked: 0 });
  });

  it('puts high risks first and never scores below zero', () => {
    const r = auditRouter(
      snapshot({
        upnp: true,
        release: '21.02.7',
        networks: [net({ encryption: 'none' })],
        firewall: firewall({ zones: [zone('wan', 'ACCEPT', true)], rules: [rule({ src: 'wan', destPort: '80' })] }),
      }),
    );
    expect(r.findings[0].level).toBe('danger');
    expect(r.findings.at(-1)?.level).toBe('warn');
    expect(r.score).toBe(0);
  });
});

describe('getAuditSnapshot on the demo router', () => {
  it('reads everything and finds the UPnP it leaves on', async () => {
    const now = 1_800_000_000_000;
    const conn = new DemoConnection(2026, () => now, 0);
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const snap = await getAuditSnapshot(conn);
    expect(snap).toMatchObject({ release: '24.10.8', upnp: true });
    expect(snap.firewall).not.toBeNull();
    expect(snap.dropbear).toHaveLength(1);
    expect(snap.networks.length).toBeGreaterThan(0);
    expect(snap.exposure).toMatchObject({ kernelChecked: true, upnpEnabled: true });
    expect(auditRouter(snap).findings.map((f) => f.id)).toEqual(['upnp', 'kernel-only', 'port-forward']);
  });
});
