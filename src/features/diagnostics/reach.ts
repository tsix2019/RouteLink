import type { DnsRecord, QuotaState } from '@/api/services/agent-control';
import type { HttpProbe } from '@/api/services/diag';
import type { ProxyConnection } from '@/api/services/proxy';
import {
  BLOCKED_ANSWERS,
  isFakeIp,
  type ReachConn,
  type ReachConnFacts,
  type ReachDeviceFacts,
  type ReachDnsFacts,
  type ReachEgressFacts,
  type ReachFacts,
  type ReachProxyFacts,
} from '@/api/services/reach';

import type { NslookupResult, PingSummary } from './tools';

/**
 * Site access check (design D): the facts of services/reach.ts judged step by step, near to far. Pure,
 * so every rule is tested; the texts come from reach-present.ts. Summaries are fixed keys, the numbers
 * live in the evidence.
 */

export type ReachStatus = 'ok' | 'warn' | 'bad' | 'none';
export type ReachStepId = 'device' | 'dns' | 'connection' | 'proxy' | 'egress';

export type ReachSummary =
  // device
  | 'paused'
  | 'parental'
  | 'quotaBlocked'
  | 'macFiltered'
  | 'offline'
  | 'quotaLimited'
  | 'limited'
  | 'deviceOk'
  // dns
  | 'dnsBlocked'
  | 'nxdomain'
  | 'dnsError'
  | 'noAddress'
  | 'fakeIp'
  | 'fakeIpNoProxy'
  | 'resolved'
  | 'noDeviceLookup'
  | 'routerBlocked'
  | 'routerFailed'
  | 'routerResolved'
  | 'dnsNotChecked'
  // connection
  | 'noTarget'
  | 'connNotChecked'
  | 'noConnection'
  | 'repliesUnknown'
  | 'replied'
  | 'noReply'
  // proxy
  | 'proxyDown'
  | 'proxyRejected'
  | 'nodeTimeout'
  | 'nodeTimeoutMaybe'
  | 'nodeSlow'
  | 'proxyOk'
  // egress
  | 'wanDown'
  | 'httpOk'
  | 'httpFailedPingOk'
  | 'tlsFailed'
  | 'unreachable'
  | 'pingOk'
  | 'pingFailed'
  | 'egressNotChecked';

export type ReachEvidence =
  | { kind: 'online'; online: boolean }
  | { kind: 'paused' }
  | { kind: 'parental'; from: string; to: string }
  | { kind: 'macFilter'; ssids: string[] }
  | { kind: 'quota'; state: QuotaState; pct: number }
  | { kind: 'limit'; download: number; upload: number }
  | { kind: 'record'; record: DnsRecord; own: boolean }
  | { kind: 'noLookup' }
  | { kind: 'router'; result: NslookupResult }
  | { kind: 'routerNotRun' }
  | { kind: 'needsDnsLog' }
  | { kind: 'targets'; ips: string[] }
  | { kind: 'conn'; conn: ReachConn }
  | { kind: 'proxy'; proxy: ReachProxyFacts }
  | { kind: 'proxyConn'; conn: ProxyConnection }
  | { kind: 'wan'; up: boolean }
  | { kind: 'ping'; summary: PingSummary }
  | { kind: 'pingNotRun' }
  | { kind: 'http'; probe: Extract<HttpProbe, { ran: true }> }
  | { kind: 'httpNotRun' };

export interface ReachStep {
  id: ReachStepId;
  status: ReachStatus;
  summary: ReachSummary;
  evidence: ReachEvidence[];
}

export interface ReachDiagnosis {
  level: 'ok' | 'warn' | 'bad';
  /** The first step with a problem, else the first with a warning. */
  conclusion?: ReachStep;
  steps: ReachStep[];
}

/** A proxy node slower than this (its last measured delay) is worth a look. */
export const SLOW_NODE_MS = 1000;

type Verdict = [ReachStatus, ReachSummary];
const blocked = (a: string) => BLOCKED_ANSWERS.includes(a);
const make = (id: ReachStepId, [status, summary]: Verdict, evidence: ReachEvidence[]): ReachStep => ({
  id,
  status,
  summary,
  evidence,
});

function deviceVerdict(f: ReachDeviceFacts): Verdict {
  const exceeded = f.quota?.state === 'exceeded';
  if (f.paused) return ['bad', 'paused'];
  if (f.parental) return ['bad', 'parental'];
  if (exceeded && f.quota?.action === 'block') return ['bad', 'quotaBlocked'];
  // An online device evidently got past the MAC filters; offline, a filter explains it.
  if (!f.online) return ['bad', f.macFiltered.length ? 'macFiltered' : 'offline'];
  if (exceeded) return ['warn', 'quotaLimited'];
  if (f.limit) return ['warn', 'limited'];
  return ['ok', 'deviceOk'];
}

export function judgeDevice(f: ReachDeviceFacts): ReachStep {
  const evidence: ReachEvidence[] = [{ kind: 'online', online: f.online }];
  if (f.paused) evidence.push({ kind: 'paused' });
  if (f.parental) evidence.push({ kind: 'parental', from: f.parental.from, to: f.parental.to });
  if (f.macFiltered.length) evidence.push({ kind: 'macFilter', ssids: f.macFiltered });
  if (f.quota) evidence.push({ kind: 'quota', state: f.quota.state, pct: f.quota.pct });
  if (f.limit) evidence.push({ kind: 'limit', download: f.limit.download, upload: f.limit.upload });
  return make('device', deviceVerdict(f), evidence);
}

/** What one answer says; null when it says nothing (NOERROR without addresses: AAAA of an IPv4-only site). */
export function answerVerdict(rcode: string, answers: string[], proxyUp: boolean): Verdict | null {
  if (rcode === 'NXDOMAIN') return ['bad', 'nxdomain'];
  if (rcode !== 'NOERROR') return ['bad', 'dnsError'];
  if (!answers.length) return null;
  if (answers.every(blocked)) return ['bad', 'dnsBlocked'];
  if (answers.some(isFakeIp)) return proxyUp ? ['ok', 'fakeIp'] : ['warn', 'fakeIpNoProxy'];
  return ['ok', 'resolved'];
}

function routerVerdict(r: NslookupResult): Verdict {
  const addresses = r.answers.flatMap((a) => (a.address ? [a.address] : []));
  if (!addresses.length) return ['bad', 'routerFailed'];
  if (addresses.every(blocked)) return ['bad', 'routerBlocked'];
  return ['ok', 'routerResolved'];
}

export function judgeDns(f: ReachDnsFacts, proxyUp: boolean): ReachStep {
  const router: ReachEvidence[] = f.router ? [{ kind: 'router', result: f.router }] : [{ kind: 'routerNotRun' }];
  if (f.device.length) {
    // Newest first: the latest answer that says something decides.
    const verdict = f.device.map((r) => answerVerdict(r.rcode, r.answers, proxyUp)).find((v) => v !== null);
    const own = f.device.slice(0, 4).map((record): ReachEvidence => ({ kind: 'record', record, own: true }));
    return make('dns', verdict ?? ['warn', 'noAddress'], [...own, ...router]);
  }
  const evidence: ReachEvidence[] = f.logged ? [] : [{ kind: 'needsDnsLog' }];
  if (f.others.length) {
    // Other devices' answers are evidence only: this device may use another resolver.
    const others = f.others.slice(0, 3).map((record): ReachEvidence => ({ kind: 'record', record, own: false }));
    return make('dns', ['none', 'noDeviceLookup'], [...evidence, ...others, ...router]);
  }
  if (f.logged) evidence.push({ kind: 'noLookup' });
  if (!f.router) return make('dns', ['none', 'dnsNotChecked'], [...evidence, ...router]);
  return make('dns', routerVerdict(f.router), [...evidence, ...router]);
}

export function judgeConnection(f: ReachConnFacts): ReachStep {
  const evidence: ReachEvidence[] = f.targets.length ? [{ kind: 'targets', ips: f.targets }] : [];
  if (!f.targets.length) return make('connection', ['none', 'noTarget'], evidence);
  if (!f.source) return make('connection', ['none', 'connNotChecked'], evidence);
  // The evidence shows few connections: answered ones first, as an `ok` verdict rests on them.
  const shown = [...f.list.filter((c) => c.replied), ...f.list.filter((c) => !c.replied)];
  evidence.push(...shown.slice(0, 5).map((conn): ReachEvidence => ({ kind: 'conn', conn })));
  if (!f.list.length) return make('connection', ['none', 'noConnection'], evidence);
  if (f.source === 'luci') return make('connection', ['none', 'repliesUnknown'], evidence);
  return make('connection', f.list.some((c) => c.replied) ? ['ok', 'replied'] : ['bad', 'noReply'], evidence);
}

const isRejected = (m: ProxyConnection) => /^REJECT/i.test(m.chains[0] ?? '');

function proxyVerdict(list: ReachProxyFacts[], isMine: (m: ProxyConnection) => boolean): Verdict {
  const mine = list.flatMap((p) => p.matches.filter(isMine));
  if (list.some((p) => p.running === false)) return ['bad', 'proxyDown'];
  if (mine.some(isRejected)) return ['bad', 'proxyRejected'];
  // Connections that go direct do not depend on the node.
  if (mine.length && mine.every((m) => /^DIRECT$/i.test(m.chains[0] ?? ''))) return ['ok', 'proxyOk'];
  const timedOut = list.filter((p) => p.delayMs === null);
  if (timedOut.length) {
    // Only this device's connection to the site through that node shows the site depends on it; SSR Plus
    // and Passwall list no connections, and OpenClash only live ones.
    const through = timedOut.some((p) => p.matches.some((m) => isMine(m) && m.chains[0] === p.node));
    return through ? ['bad', 'nodeTimeout'] : ['warn', 'nodeTimeoutMaybe'];
  }
  if (list.some((p) => (p.delayMs ?? 0) > SLOW_NODE_MS)) return ['warn', 'nodeSlow'];
  return ['ok', 'proxyOk'];
}

/** Null without a proxy that is switched on: the step is left out (design D, step 4). */
export function judgeProxy(list: ReachProxyFacts[], deviceIp?: string): ReachStep | null {
  if (!list.length) return null;
  const isMine = (m: ProxyConnection) => !deviceIp || m.sourceIp === deviceIp;
  const mine = list.flatMap((p) => p.matches.filter(isMine));
  // The evidence shows few connections: rejected ones first, so the one behind the verdict is there.
  const shown = [...mine.filter(isRejected), ...mine.filter((m) => !isRejected(m))];
  const evidence: ReachEvidence[] = [
    ...list.map((proxy): ReachEvidence => ({ kind: 'proxy', proxy })),
    ...shown.slice(0, 3).map((conn): ReachEvidence => ({ kind: 'proxyConn', conn })),
  ];
  return make('proxy', proxyVerdict(list, isMine), evidence);
}

function egressVerdict(f: ReachEgressFacts): Verdict {
  if (f.wanUp === false) return ['bad', 'wanDown'];
  const pinged = !!f.ping && f.ping.received > 0;
  // A failed handshake means the site answered at TCP level: something is off, but it is reachable.
  if (f.http.ran && f.http.error === 'tls') return ['warn', 'tlsFailed'];
  // Many sites drop ping: an HTTPS answer decides when there is one.
  if (f.http.ran) return f.http.ok ? ['ok', 'httpOk'] : pinged ? ['warn', 'httpFailedPingOk'] : ['bad', 'unreachable'];
  if (!f.ping) return ['none', 'egressNotChecked'];
  return pinged ? ['ok', 'pingOk'] : ['warn', 'pingFailed'];
}

export function judgeEgress(f: ReachEgressFacts): ReachStep {
  const evidence: ReachEvidence[] = [];
  if (f.wanUp !== undefined) evidence.push({ kind: 'wan', up: f.wanUp });
  evidence.push(f.ping ? { kind: 'ping', summary: f.ping } : { kind: 'pingNotRun' });
  evidence.push(f.http.ran ? { kind: 'http', probe: f.http } : { kind: 'httpNotRun' });
  return make('egress', egressVerdict(f), evidence);
}

export function diagnoseReach(f: ReachFacts): ReachDiagnosis {
  const proxyUp = f.proxies.some((p) => p.running !== false);
  const proxy = judgeProxy(f.proxies, f.deviceIp);
  const steps = [
    judgeDevice(f.device),
    judgeDns(f.dns, proxyUp),
    judgeConnection(f.connections),
    ...(proxy ? [proxy] : []),
    judgeEgress(f.egress),
  ];
  const conclusion = steps.find((s) => s.status === 'bad') ?? steps.find((s) => s.status === 'warn');
  return { level: conclusion ? (conclusion.status as 'warn' | 'bad') : 'ok', conclusion, steps };
}
