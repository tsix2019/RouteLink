import Storage from 'expo-sqlite/kv-store';

import type { RouterConnection } from '@/api/connection/types';
import { getAgentDevices } from '@/api/services/agent';
import { getClients } from '@/api/services/clients';
import {
  getTrafficReport,
  lastCompleted,
  periodKey,
  type ReportKind,
  type ReportPeriod,
} from '@/api/services/traffic-report';
import { currentLanguage, i18n, type AppT } from '@/i18n';
import { labelFor } from '@/features/traffic/labels';
import { reportNotification } from '@/features/traffic/report-text';

const MEMORY = 'routelink.report';

/** Per router: the last period reported, per kind. */
export type ReportMemory = Partial<Record<ReportKind, string>>;

/**
 * The periods to report now: the last finished month (week) when it was not reported yet. The first round
 * only learns, so turning reports on mid-month does not send last month's at once.
 */
export function dueReports(
  memory: ReportMemory | undefined,
  kinds: readonly ReportKind[],
  now: Date,
): { due: ReportPeriod[]; learnt: ReportMemory } {
  const due: ReportPeriod[] = [];
  const learnt: ReportMemory = { ...memory };
  for (const kind of kinds) {
    const last = lastCompleted(kind, now);
    const key = periodKey(last);
    if (memory?.[kind] === undefined) learnt[kind] = key;
    else if (memory[kind] !== key) due.push(last);
  }
  return { due, learnt };
}

async function load(): Promise<Record<string, ReportMemory>> {
  try {
    return JSON.parse((await Storage.getItem(MEMORY)) ?? '{}') as Record<string, ReportMemory>;
  } catch {
    return {};
  }
}

export type ReportNotify = (title: string, body: string, data?: Record<string, unknown>) => Promise<void>;

/**
 * Sends the due report notifications of one reachable router. A report that could not be read is tried
 * again on the next round; a router without any source counts as reported (nothing to say).
 */
export async function sendDueReports(
  conn: RouterConnection,
  router: { id: string; name: string },
  kinds: readonly ReportKind[],
  notify: ReportNotify,
  nowMs: number,
): Promise<number> {
  if (!kinds.length) return 0;
  const all = await load();
  const { due, learnt } = dueReports(all[router.id], kinds, new Date(nowMs));
  const memory = { ...learnt };
  let sent = 0;
  for (const period of due) {
    try {
      const report = await getTrafficReport(conn, period, nowMs);
      if (report) {
        const [clients, devices] = await Promise.all([
          getClients(conn).catch(() => []),
          getAgentDevices(conn).catch(() => []),
        ]);
        const t = i18n.t.bind(i18n) as AppT;
        const name = (mac: string) => labelFor(mac, clients, devices).name;
        const m = reportNotification(t, currentLanguage(), report, router.name, name);
        await notify(m.title, m.body, {
          url: `/network/traffic/report?period=${encodeURIComponent(periodKey(period))}`,
          routerId: router.id,
        });
        sent++;
      }
      memory[period.kind] = periodKey(period);
    } catch {
      // Unreachable mid-way or a plugin error: next round.
    }
  }
  await Storage.setItem(MEMORY, JSON.stringify({ ...all, [router.id]: memory }));
  return sent;
}
