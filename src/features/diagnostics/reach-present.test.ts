import { REACH_PING_COUNT, type ReachFacts } from '@/api/services/reach';
import { i18n, initI18n, type AppT } from '@/i18n';
import { formatClock } from '@/utils/dates';

import { diagnoseReach, type ReachEvidence } from './reach';
import { reachEvidenceText, reachHeadline, reachMark, reachSummaryText, reachText } from './reach-present';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageCode: 'en' }] }));

beforeAll(() => {
  initI18n('en');
});
const T = i18n.t.bind(i18n) as unknown as AppT;
const TS = 1_800_000_000;

function blockedFacts(): ReachFacts {
  return {
    host: 'www.example.com',
    mac: 'AA:BB:CC:00:00:01',
    deviceName: 'Laptop',
    deviceIp: '192.168.1.20',
    names: { 'AA:BB:CC:00:00:02': 'Tablet' },
    device: { online: true, paused: false, macFiltered: [], parental: null },
    dns: {
      logged: true,
      device: [
        {
          ts: TS,
          mac: 'AA:BB:CC:00:00:01',
          name: 'www.example.com',
          type: 'A',
          rcode: 'NOERROR',
          answers: ['0.0.0.0'],
        },
      ],
      others: [],
      router: { answers: [{ name: 'www.example.com', address: '198.51.100.7' }] },
    },
    connections: { targets: [], source: null, list: [] },
    proxies: [],
    egress: { wanUp: true, ping: null, http: { ran: true, tool: 'curl', ok: true, status: 200, ms: 180 } },
  };
}

describe('reach texts', () => {
  it('maps the statuses onto the existing marks', () => {
    expect(['ok', 'warn', 'bad', 'none'].map((s) => reachMark(s as 'ok'))).toEqual(['ok', 'warn', 'fail', 'skip']);
  });

  it('heads with the step and its summary', () => {
    const d = diagnoseReach(blockedFacts());
    expect(reachHeadline(T, d, false)).toEqual({
      state: 'fail',
      title: 'The problem may be at: DNS lookup',
      detail: 'The name is blocked (answered 0.0.0.0 or ::), usually by an ad filter',
    });
    expect(reachHeadline(T, undefined, true)).toEqual({ state: 'running', title: 'Checking…' });
    expect(reachHeadline(T, undefined, false)).toEqual({ state: 'pending', title: 'No result yet' });
    expect(reachHeadline(T, undefined, false, true)).toEqual({ state: 'fail', title: "Couldn't run the check" });
    expect(reachHeadline(T, undefined, true, true)).toEqual({ state: 'running', title: 'Checking…' });
    expect(reachSummaryText(T, d.steps[0])).toBe('Online and not blocked');
    // dnsmasq-based filters (adblock, local=/x/) answer NXDOMAIN too.
    expect(reachSummaryText(T, { ...d.steps[1], summary: 'nxdomain' })).toMatch(/or a filter on the network/);
  });

  it('writes the evidence', () => {
    const say = (e: ReachEvidence) => reachEvidenceText(T, e, (mac) => (mac === 'AA:BB:CC:00:00:02' ? 'Tablet' : mac));
    const record = blockedFacts().dns.device[0];
    expect(say({ kind: 'record', record, own: true })).toBe(
      `${formatClock(TS)} looked up www.example.com (A): 0.0.0.0`,
    );
    expect(
      say({
        kind: 'record',
        record: { ...record, mac: 'AA:BB:CC:00:00:02', rcode: 'NXDOMAIN', answers: [] },
        own: false,
      }),
    ).toBe(`${formatClock(TS)} Tablet looked up www.example.com (A): NXDOMAIN`);
    expect(say({ kind: 'conn', conn: { protocol: 'tcp', dst: '198.51.100.7', dport: 443, replied: false } })).toBe(
      'TCP 198.51.100.7:443, no answer',
    );
    expect(say({ kind: 'limit', download: 4000, upload: 0 })).toBe('Speed limit now: down 4.0 Mbps, up no limit');
    expect(say({ kind: 'limit', download: 512, upload: 20_000 })).toBe('Speed limit now: down 512 Kbps, up 20.0 Mbps');
    expect(say({ kind: 'ping', summary: { transmitted: 0, received: 0, lossPct: 100, replies: [] } })).toBe(
      `Router ping: none of ${REACH_PING_COUNT} answered`,
    );
    expect(
      say({
        kind: 'http',
        probe: { ran: true, tool: 'curl', ok: false, error: 'timeout', detail: 'curl exit 28', ms: 8000 },
      }),
    ).toBe('Router HTTPS request failed: timed out');
    expect(
      say({
        kind: 'http',
        probe: {
          ran: true,
          tool: 'uclient-fetch',
          ok: false,
          error: 'other',
          detail: 'Failed to send request',
          ms: 90,
        },
      }),
    ).toBe('Router HTTPS request failed: Failed to send request');
    expect(
      say({ kind: 'proxy', proxy: { plugin: 'openclash', running: true, node: 'HK 01', delayMs: 38, matches: [] } }),
    ).toBe('OpenClash is running · node HK 01 · 38 ms');
    expect(
      say({
        kind: 'proxyConn',
        conn: {
          host: 'github.com',
          chains: ['HK 01', 'Auto', 'Proxy'],
          rule: 'DomainSuffix',
          rulePayload: 'github.com',
          upload: 0,
          download: 0,
        },
      }),
    ).toBe('github.com → Proxy → Auto → HK 01 (rule DomainSuffix github.com)');
  });

  it('shares in the one-click diagnosis layout', () => {
    const facts = blockedFacts();
    const text = reachText(T, 'en', { router: 'Home', at: TS, facts, diagnosis: diagnoseReach(facts) });
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^RouteLink site access check · Laptop → www\.example\.com · Home · /);
    expect(lines[1]).toBe(
      'The problem may be at: DNS lookup — The name is blocked (answered 0.0.0.0 or ::), usually by an ad filter',
    );
    expect(lines[2]).toBe('');
    expect(lines[3]).toBe('[OK] Device: Online and not blocked; The device is online');
    expect(lines[4]).toMatch(/^\[Problem\] DNS lookup: The name is blocked .*; Router's own lookup: 198\.51\.100\.7$/);
  });

  it('leaves other devices’ lookups out of the shared text', () => {
    const facts = blockedFacts();
    const other = { ...facts.dns.device[0], mac: 'AA:BB:CC:00:00:02' };
    facts.dns.device = [];
    facts.dns.others = [other, { ...other, ts: TS - 60 }];
    facts.names = { 'AA:BB:CC:00:00:02': 'Tablet' };
    const diagnosis = diagnoseReach(facts);
    const dns = diagnosis.steps.find((s) => s.id === 'dns')!;
    // Still on screen.
    expect(dns.evidence.filter((e) => e.kind === 'record')).toHaveLength(2);
    const text = reachText(T, 'en', { router: 'Home', at: TS, facts, diagnosis });
    expect(text).not.toMatch(/Tablet|AA:BB:CC:00:00:02/);
    const line = text.split('\n').find((l) => l.includes('DNS lookup:'))!;
    expect(line).toContain('Lookups by other devices: 2 (not shared)');
    expect(line).not.toContain('0.0.0.0');
  });
});
