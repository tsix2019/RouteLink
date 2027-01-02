import type { DnsRecord } from '@/api/services/agent-control';
import type { ReachFacts, ReachProxyFacts } from '@/api/services/reach';

import { diagnoseReach, judgeDns, judgeEgress, judgeProxy, type ReachStatus } from './reach';
import type { PingSummary } from './tools';

const MAC = 'AA:BB:CC:00:00:01';
const rec = (o: Partial<DnsRecord> = {}): DnsRecord => ({
  ts: 1_800_000_000,
  mac: MAC,
  name: 'www.example.com',
  type: 'A',
  rcode: 'NOERROR',
  answers: ['198.51.100.7'],
  ...o,
});
const ping = (received: number): PingSummary => ({
  transmitted: 3,
  received,
  lossPct: ((3 - received) / 3) * 100,
  avg: received ? 12 : undefined,
  replies: [],
});

function healthy(): ReachFacts {
  return {
    host: 'www.example.com',
    mac: MAC,
    deviceName: 'Laptop',
    deviceIp: '192.168.1.20',
    names: {},
    device: { online: true, paused: false, macFiltered: [], parental: null },
    dns: {
      logged: true,
      device: [rec()],
      others: [],
      router: { answers: [{ name: 'www.example.com', address: '198.51.100.7' }] },
    },
    connections: {
      targets: ['198.51.100.7'],
      source: 'raw',
      list: [
        { protocol: 'tcp', dst: '198.51.100.7', dport: 443, state: 'ESTABLISHED', replied: true, replyBytes: 7000 },
      ],
    },
    proxies: [],
    egress: { wanUp: true, ping: ping(3), http: { ran: true, tool: 'curl', ok: true, status: 200, ms: 180 } },
  };
}
const statuses = (f: ReachFacts) => diagnoseReach(f).steps.map((s) => [s.id, s.status, s.summary]);
const stepOf = (f: ReachFacts, id: string) => diagnoseReach(f).steps.find((s) => s.id === id)!;

describe('diagnoseReach', () => {
  it('passes a healthy device, without a proxy step when no proxy is on', () => {
    const d = diagnoseReach(healthy());
    expect(d.level).toBe('ok');
    expect(d.conclusion).toBeUndefined();
    expect(statuses(healthy())).toEqual([
      ['device', 'ok', 'deviceOk'],
      ['dns', 'ok', 'resolved'],
      ['connection', 'ok', 'replied'],
      ['egress', 'ok', 'httpOk'],
    ]);
  });

  it('concludes with the first problem, else the first warning', () => {
    const f = healthy();
    f.device.limit = { download: 4000, upload: 1000 };
    f.dns.device = [rec({ answers: ['0.0.0.0'] })];
    const d = diagnoseReach(f);
    expect([d.level, d.conclusion?.id, d.conclusion?.summary]).toEqual(['bad', 'dns', 'dnsBlocked']);
    const w = healthy();
    w.device.limit = { download: 4000, upload: 1000 };
    expect([diagnoseReach(w).level, diagnoseReach(w).conclusion?.summary]).toEqual(['warn', 'limited']);
  });
});

describe('a stock router with nothing but the basics', () => {
  it('has no problem step from what it could not check', () => {
    for (const source of [null, 'luci'] as const) {
      for (const pinged of [null, ping(0)]) {
        const f = healthy();
        f.dns = {
          logged: false,
          device: [],
          others: [],
          router: { answers: [{ name: 'www.example.com', address: '198.51.100.7' }] },
        };
        f.connections = {
          targets: ['198.51.100.7'],
          source,
          list: source ? [{ protocol: 'tcp', dst: '198.51.100.7', dport: 443 }] : [],
        };
        f.egress = { wanUp: true, ping: pinged, http: { ran: false } };
        const d = diagnoseReach(f);
        expect(d.steps.filter((s) => s.status === 'bad')).toEqual([]);
        expect(d.level).not.toBe('bad');
      }
    }
  });
});

describe('device step', () => {
  const device = (o: Partial<ReachFacts['device']>) => {
    const f = healthy();
    f.device = { ...f.device, ...o };
    const s = stepOf(f, 'device');
    return [s.status, s.summary];
  };

  it('blocks before it judges being offline', () => {
    expect(device({ paused: true, online: false })).toEqual(['bad', 'paused']);
    expect(device({ parental: { from: '21:00', to: '07:00' } })).toEqual(['bad', 'parental']);
    expect(device({ quota: { state: 'exceeded', action: 'block', pct: 100 } })).toEqual(['bad', 'quotaBlocked']);
    expect(device({ online: false, macFiltered: ['Home'] })).toEqual(['bad', 'macFiltered']);
    expect(device({ online: false })).toEqual(['bad', 'offline']);
  });

  it('warns about slowing down, and keeps a filter of another network as evidence only', () => {
    expect(device({ quota: { state: 'exceeded', action: 'limit', pct: 104 } })).toEqual(['warn', 'quotaLimited']);
    expect(device({ quota: { state: 'warned', action: 'block', pct: 85 } })).toEqual(['ok', 'deviceOk']);
    const f = healthy();
    f.device.macFiltered = ['Guest'];
    expect(stepOf(f, 'device')).toMatchObject({
      status: 'ok',
      evidence: [
        { kind: 'online', online: true },
        { kind: 'macFilter', ssids: ['Guest'] },
      ],
    });
  });
});

describe('DNS step', () => {
  const dns = (o: Partial<ReachFacts['dns']>, proxyUp = false) => {
    const s = judgeDns({ ...healthy().dns, ...o }, proxyUp);
    return [s.status, s.summary];
  };

  it('lets the newest answer that says something decide', () => {
    expect(dns({ device: [rec({ answers: ['0.0.0.0'] }), rec()] })).toEqual(['bad', 'dnsBlocked']);
    expect(dns({ device: [rec({ type: 'AAAA', answers: [] }), rec({ answers: ['::'] })] })).toEqual([
      'bad',
      'dnsBlocked',
    ]);
    expect(dns({ device: [rec({ rcode: 'NXDOMAIN', answers: [] })] })).toEqual(['bad', 'nxdomain']);
    expect(dns({ device: [rec({ rcode: 'SERVFAIL', answers: [] })] })).toEqual(['bad', 'dnsError']);
    expect(dns({ device: [rec({ type: 'AAAA', answers: [] })] })).toEqual(['warn', 'noAddress']);
  });

  it('accepts FakeIP answers only while a proxy runs', () => {
    expect(dns({ device: [rec({ answers: ['198.18.0.12'] })] }, true)).toEqual(['ok', 'fakeIp']);
    expect(dns({ device: [rec({ answers: ['198.18.0.12'] })] }, false)).toEqual(['warn', 'fakeIpNoProxy']);
  });

  it('only shows other devices’ lookups, without concluding from them', () => {
    const s = judgeDns(
      { ...healthy().dns, device: [], others: [rec({ mac: 'AA:BB:CC:00:00:02', answers: ['0.0.0.0'] })] },
      false,
    );
    expect([s.status, s.summary]).toEqual(['none', 'noDeviceLookup']);
    expect(s.evidence[0]).toMatchObject({ kind: 'record', own: false });
  });

  it('falls back to the router’s own lookup', () => {
    expect(dns({ device: [], logged: false })).toEqual(['ok', 'routerResolved']);
    expect(judgeDns({ ...healthy().dns, device: [], logged: false }, false).evidence[0]).toEqual({
      kind: 'needsDnsLog',
    });
    expect(judgeDns({ ...healthy().dns, device: [] }, false).evidence[0]).toEqual({ kind: 'noLookup' });
    expect(dns({ device: [], router: { answers: [], error: 'NXDOMAIN' } })).toEqual(['bad', 'routerFailed']);
    expect(dns({ device: [], router: { answers: [{ name: 'www.example.com', address: '0.0.0.0' }] } })).toEqual([
      'bad',
      'routerBlocked',
    ]);
    expect(dns({ device: [], router: null })).toEqual(['none', 'dnsNotChecked']);
  });
});

describe('connection step', () => {
  const connection = (o: Partial<ReachFacts['connections']>) => {
    const f = healthy();
    f.connections = { ...f.connections, ...o };
    const s = stepOf(f, 'connection');
    return [s.status, s.summary];
  };

  it('needs addresses and a readable table', () => {
    expect(connection({ targets: [] })).toEqual(['none', 'noTarget']);
    expect(connection({ source: null })).toEqual(['none', 'connNotChecked']);
    expect(connection({ list: [] })).toEqual(['none', 'noConnection']);
    expect(connection({ source: 'luci', list: [{ protocol: 'tcp', dst: '198.51.100.7', bytes: 300 }] })).toEqual([
      'none',
      'repliesUnknown',
    ]);
  });

  it('shows the connections the verdict rests on first', () => {
    const f = healthy();
    const unreplied = [1, 2, 3, 4, 5, 6].map((n) => ({
      protocol: 'udp',
      dst: '198.51.100.7',
      dport: 1000 + n,
      replied: false,
    }));
    f.connections.list = [
      ...unreplied,
      { protocol: 'tcp', dst: '198.51.100.7', dport: 443, replied: true, replyBytes: 7000 },
    ];
    const s = stepOf(f, 'connection');
    expect([s.status, s.summary]).toEqual(['ok', 'replied']);
    const shown = s.evidence.flatMap((e) => (e.kind === 'conn' ? [e.conn] : []));
    expect(shown).toHaveLength(5);
    expect(shown[0]).toMatchObject({ dport: 443, replied: true });
  });

  it('blames the far end when nothing comes back', () => {
    expect(connection({ list: [{ protocol: 'tcp', dst: '198.51.100.7', dport: 443, replied: false }] })).toEqual([
      'bad',
      'noReply',
    ]);
  });
});

describe('proxy step', () => {
  const proxy = (o: Partial<ReachProxyFacts>, ip = '192.168.1.20'): [ReachStatus, string] | null => {
    const s = judgeProxy([{ plugin: 'openclash', running: true, node: 'HK 01', delayMs: 40, matches: [], ...o }], ip);
    return s ? [s.status, s.summary] : null;
  };
  const conn = (chains: string[], sourceIp = '192.168.1.20') => ({
    host: 'www.example.com',
    sourceIp,
    chains,
    upload: 0,
    download: 0,
  });

  it('is left out without a proxy that is on', () => {
    expect(judgeProxy([], '192.168.1.20')).toBeNull();
  });

  it('checks the process, the rules and the node', () => {
    expect(proxy({})).toEqual(['ok', 'proxyOk']);
    expect(proxy({ running: false })).toEqual(['bad', 'proxyDown']);
    expect(proxy({ matches: [conn(['REJECT'])] })).toEqual(['bad', 'proxyRejected']);
    expect(proxy({ matches: [conn(['REJECT'], '192.168.1.99')] })).toEqual(['ok', 'proxyOk']);
    expect(proxy({ delayMs: 1500 })).toEqual(['warn', 'nodeSlow']);
    // Going direct, the node does not matter.
    expect(proxy({ delayMs: null, matches: [conn(['DIRECT'])] })).toEqual(['ok', 'proxyOk']);
    expect(proxy({ delayMs: null, matches: [conn(['direct'])] })).toEqual(['ok', 'proxyOk']);
  });

  it('blames a timed-out node only when this site goes through it', () => {
    // A connection of this device to the site rides the node.
    expect(proxy({ delayMs: null, matches: [conn(['HK 01', 'Proxy'])] })).toEqual(['bad', 'nodeTimeout']);
    // Nothing shows the site uses it (no connection list, e.g. SSR Plus / Passwall, or none live).
    expect(proxy({ delayMs: null })).toEqual(['warn', 'nodeTimeoutMaybe']);
    // Only another device's connection, or this device's through another node.
    expect(proxy({ delayMs: null, matches: [conn(['HK 01'], '192.168.1.99')] })).toEqual(['warn', 'nodeTimeoutMaybe']);
    expect(proxy({ delayMs: null, matches: [conn(['JP 02', 'Proxy'])] })).toEqual(['warn', 'nodeTimeoutMaybe']);
  });

  it('shows the rejected connection even behind many others', () => {
    const matches = [conn(['HK 01']), conn(['HK 01']), conn(['HK 01']), conn(['REJECT'])];
    const s = judgeProxy([{ plugin: 'openclash', running: true, delayMs: 40, matches }], '192.168.1.20')!;
    expect(s.summary).toBe('proxyRejected');
    const shown = s.evidence.flatMap((e) => (e.kind === 'proxyConn' ? [e.conn.chains[0]] : []));
    expect(shown).toHaveLength(3);
    expect(shown[0]).toBe('REJECT');
  });
});

describe('egress step', () => {
  const egress = (o: Partial<ReachFacts['egress']>) => {
    const s = judgeEgress({ ...healthy().egress, ...o });
    return [s.status, s.summary];
  };

  it('trusts HTTPS over ping', () => {
    expect(egress({ wanUp: false })).toEqual(['bad', 'wanDown']);
    expect(egress({ ping: ping(0) })).toEqual(['ok', 'httpOk']);
    const failed = { ran: true as const, tool: 'curl' as const, ok: false, error: 'timeout' as const, ms: 8000 };
    expect(egress({ http: failed })).toEqual(['warn', 'httpFailedPingOk']);
    expect(egress({ http: failed, ping: ping(0) })).toEqual(['bad', 'unreachable']);
  });

  it('only warns about a failed TLS handshake: the site answered', () => {
    const tls = { ran: true as const, tool: 'curl' as const, ok: false, error: 'tls' as const, ms: 300 };
    expect(egress({ http: tls, ping: ping(0) })).toEqual(['warn', 'tlsFailed']);
    expect(egress({ http: tls })).toEqual(['warn', 'tlsFailed']);
  });

  it('uses ping when HTTPS could not be checked', () => {
    expect(egress({ http: { ran: false } })).toEqual(['ok', 'pingOk']);
    expect(egress({ http: { ran: false }, ping: ping(0) })).toEqual(['warn', 'pingFailed']);
    expect(egress({ http: { ran: false }, ping: null })).toEqual(['none', 'egressNotChecked']);
  });
});
