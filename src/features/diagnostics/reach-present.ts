import type { DnsRecord } from '@/api/services/agent-control';
import { REACH_PING_COUNT, type ReachFacts } from '@/api/services/reach';
import type { AppLanguage, AppT } from '@/i18n';
import { formatClock, formatDayTime } from '@/utils/dates';
import { formatBitRate, formatBytes } from '@/utils/format';

import { round1 } from './present';
import type { ReachDiagnosis, ReachEvidence, ReachStatus, ReachStep } from './reach';
import type { MarkState } from './StatusMark';
import type { NslookupResult } from './tools';

/** How the site access check reads on screen and in the shared text. */

export const reachMark = (s: ReachStatus): MarkState => (s === 'bad' ? 'fail' : s === 'none' ? 'skip' : s);

export const reachSummaryText = (t: AppT, step: ReachStep) => t(`diagnostics:reach.summary.${step.summary}`);

/** kbit/s as the plugin stores limits; 0 is no limit. */
const rate = (t: AppT, kbit: number) =>
  kbit ? formatBitRate(kbit * 1000) : t('diagnostics:reach.evidence.unlimited');

function recordResult(t: AppT, r: DnsRecord): string {
  if (r.rcode !== 'NOERROR') return r.rcode;
  return r.answers.length ? r.answers.join(', ') : t('diagnostics:reach.evidence.noAnswer');
}

function lookupResult(t: AppT, r: NslookupResult): string {
  const addresses = r.answers.flatMap((a) => (a.address ? [a.address] : []));
  if (addresses.length) return addresses.join(', ');
  return r.error ?? t('diagnostics:reach.evidence.noAnswer');
}

export function reachEvidenceText(t: AppT, e: ReachEvidence, nameOf: (mac: string) => string): string {
  switch (e.kind) {
    case 'online':
      return t(e.online ? 'diagnostics:reach.evidence.online' : 'diagnostics:reach.evidence.offline');
    case 'paused':
      return t('diagnostics:reach.evidence.paused');
    case 'parental':
      return t('diagnostics:reach.evidence.parental', { window: `${e.from}–${e.to}` });
    case 'macFilter':
      return t('diagnostics:reach.evidence.macFilter', { ssids: e.ssids.join(', ') });
    case 'quota':
      return t('diagnostics:reach.evidence.quota', {
        pct: round1(e.pct),
        state: t(`diagnostics:reach.quotaState.${e.state}`),
      });
    case 'limit':
      return t('diagnostics:reach.evidence.limit', { down: rate(t, e.download), up: rate(t, e.upload) });
    case 'record': {
      const r = e.record;
      const values = { time: formatClock(r.ts), name: r.name, type: r.type, result: recordResult(t, r) };
      return e.own
        ? t('diagnostics:reach.evidence.recordOwn', values)
        : t('diagnostics:reach.evidence.recordOther', { ...values, device: nameOf(r.mac) });
    }
    case 'noLookup':
      return t('diagnostics:reach.evidence.noLookup');
    case 'router':
      return t('diagnostics:reach.evidence.router', { result: lookupResult(t, e.result) });
    case 'routerNotRun':
      return t('diagnostics:reach.evidence.routerNotRun');
    case 'needsDnsLog':
      return t('diagnostics:reach.evidence.needsDnsLog');
    case 'targets':
      return t('diagnostics:reach.evidence.targets', { ips: e.ips.join(', ') });
    case 'conn': {
      const c = e.conn;
      const values = { proto: c.protocol.toUpperCase(), dst: c.dport ? `${c.dst}:${c.dport}` : c.dst };
      if (c.replied === undefined)
        return t('diagnostics:reach.evidence.connTotal', { ...values, bytes: formatBytes(c.bytes ?? 0) });
      if (!c.replied) return t('diagnostics:reach.evidence.connNoReply', values);
      return c.replyBytes
        ? t('diagnostics:reach.evidence.connReplied', { ...values, bytes: formatBytes(c.replyBytes) })
        : t('diagnostics:reach.evidence.connAnswered', values);
    }
    case 'proxy': {
      const p = e.proxy;
      const plugin = t(`proxy:plugin.${p.plugin}`);
      return [
        p.running === false
          ? t('diagnostics:reach.evidence.proxyStopped', { plugin })
          : t('diagnostics:reach.evidence.proxyRunning', { plugin }),
        p.node ? t('diagnostics:reach.evidence.proxyNode', { node: p.node }) : undefined,
        p.delayMs === null
          ? t('diagnostics:reach.evidence.proxyNodeTimeout')
          : p.delayMs !== undefined
            ? t('diagnostics:reach.evidence.proxyDelay', { ms: Math.round(p.delayMs) })
            : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'proxyConn': {
      const c = e.conn;
      return t('diagnostics:reach.evidence.proxyConn', {
        host: c.host,
        // The outermost group first, down to the node.
        chain: [...c.chains].reverse().join(' → '),
        rule: c.rulePayload ? `${c.rule ?? ''} ${c.rulePayload}`.trim() : (c.rule ?? '—'),
      });
    }
    case 'wan':
      return t(e.up ? 'diagnostics:reach.evidence.wanUp' : 'diagnostics:reach.evidence.wanDown');
    case 'ping': {
      const p = e.summary;
      if (p.received > 0)
        return t('diagnostics:reach.evidence.ping', {
          received: p.received,
          sent: p.transmitted,
          ms: round1(p.avg ?? 0),
        });
      if (p.error) return t('diagnostics:reach.evidence.pingError', { error: p.error });
      return t('diagnostics:reach.evidence.pingLost', { sent: p.transmitted || REACH_PING_COUNT });
    }
    case 'pingNotRun':
      return t('diagnostics:reach.evidence.pingNotRun');
    case 'http': {
      const h = e.probe;
      const ms = Math.round(h.ms);
      if (h.ok)
        return h.status
          ? t('diagnostics:reach.evidence.httpOk', { status: h.status, ms })
          : t('diagnostics:reach.evidence.httpAnswered', { ms });
      const error =
        !h.error || h.error === 'other'
          ? t('diagnostics:reach.httpError.other', { detail: h.detail ?? '—' })
          : t(`diagnostics:reach.httpError.${h.error}`);
      return t('diagnostics:reach.evidence.httpFailed', { error });
    }
    case 'httpNotRun':
      return t('diagnostics:reach.evidence.httpNotRun');
  }
}

export interface ReachHeadline {
  state: MarkState;
  title: string;
  /** The conclusion's summary. */
  detail?: string;
}

/** `failed`: the check threw (the page shows why under the headline). */
export function reachHeadline(
  t: AppT,
  d: ReachDiagnosis | undefined,
  running: boolean,
  failed = false,
): ReachHeadline {
  if (running) return { state: 'running', title: t('diagnostics:reach.headline.running') };
  if (failed) return { state: 'fail', title: t('diagnostics:reach.headline.failed') };
  if (!d) return { state: 'pending', title: t('diagnostics:reach.headline.idle') };
  if (!d.conclusion) return { state: 'ok', title: t('diagnostics:reach.headline.ok') };
  const step = t(`diagnostics:reach.step.${d.conclusion.id}`);
  return {
    state: reachMark(d.level),
    title: t(`diagnostics:reach.headline.${d.level as 'warn' | 'bad'}`, { step }),
    detail: reachSummaryText(t, d.conclusion),
  };
}

/** Other devices' lookups show who looked up what: on screen only, the shared text just counts them. */
const othersRecord = (e: ReachEvidence) => e.kind === 'record' && !e.own;

/** Same layout as the one-click diagnosis (diagnosisText): title, headline, a blank line, a line per step. */
export function reachText(
  t: AppT,
  lang: AppLanguage,
  r: { router: string; at: number; facts: ReachFacts; diagnosis: ReachDiagnosis },
): string {
  const nameOf = (mac: string) => r.facts.names[mac] ?? mac;
  const title = t('diagnostics:reach.shareText.title', {
    device: r.facts.deviceName,
    host: r.facts.host,
    router: r.router,
    time: formatDayTime(r.at, lang, { year: true }),
  });
  const head = reachHeadline(t, r.diagnosis, false);
  const body = r.diagnosis.steps
    .map((s) => {
      const label = t(`diagnostics:reach.step.${s.id}`);
      const others = s.evidence.filter(othersRecord).length;
      const facts = [
        reachSummaryText(t, s),
        ...s.evidence.filter((e) => !othersRecord(e)).map((e) => reachEvidenceText(t, e, nameOf)),
        ...(others ? [t('diagnostics:reach.shareText.othersLeftOut', { count: others })] : []),
      ];
      const line = t('diagnostics:share.line', { label, facts: facts.join(t('diagnostics:share.separator')) });
      return `${t(`diagnostics:reach.shareText.status.${s.status}`)} ${line}`;
    })
    .join('\n');
  return `${title}\n${[head.title, head.detail].filter(Boolean).join(' — ')}\n\n${body}`;
}
