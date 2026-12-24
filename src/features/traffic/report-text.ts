import { change, type ReportPeriod, type TrafficReport } from '@/api/services/traffic-report';
import type { AppLanguage, AppT } from '@/i18n';
import { formatDay, formatMonthYear } from '@/utils/dates';
import { formatBytes, formatDuration } from '@/utils/format';

/** "2026年11月" / "November 2026"; a week "12月14日 – 12月20日" / "Dec 14 – Dec 20". */
export function periodTitle(lang: AppLanguage, p: ReportPeriod): string {
  if (p.kind === 'month') return formatMonthYear(p.start, lang);
  const last = p.end - 12 * 3600; // noon of the last day: safe across a DST change
  return `${formatDay(p.start, lang)} – ${formatDay(last, lang)}`;
}

/** "+12%" / "−8%"; null when there is nothing to compare with. */
export function changeText(ratio: number | null): string | null {
  if (ratio === null) return null;
  const pct = Math.round(ratio * 100);
  return pct > 0 ? `+${pct}%` : pct < 0 ? `−${Math.abs(pct)}%` : '±0%';
}

/** The summary notification at the start of a month or week. */
export function reportNotification(
  t: AppT,
  lang: AppLanguage,
  r: TrafficReport,
  router: string,
  name: (mac: string) => string,
): { title: string; body: string } {
  const title = t(r.period.kind === 'month' ? 'traffic:report.notify.monthTitle' : 'traffic:report.notify.weekTitle', {
    router,
    period: periodTitle(lang, r.period),
  });
  const lines: string[] = [];
  if (r.total) {
    const diff = changeText(change(r.total, r.previousTotal));
    lines.push(
      t(diff ? 'traffic:report.notify.totalChange' : 'traffic:report.notify.total', {
        down: formatBytes(r.total.rx),
        up: formatBytes(r.total.tx),
        change: diff ?? '',
      }),
    );
  }
  const top = r.topDevices?.[0];
  if (top) lines.push(t('traffic:report.notify.top', { name: name(top.mac), bytes: formatBytes(top.rx + top.tx) }));
  if (r.newDevices?.length) lines.push(t('traffic:report.notify.newDevices', { count: r.newDevices.length }));
  return { title, body: lines.join(lang === 'zh-CN' ? '；' : '; ') };
}

/** Plain text for the share sheet. */
export function reportText(
  t: AppT,
  lang: AppLanguage,
  r: TrafficReport,
  router: string,
  name: (mac: string) => string,
): string {
  const out: string[] = [
    t(r.period.kind === 'month' ? 'traffic:report.share.monthTitle' : 'traffic:report.share.weekTitle', {
      router,
      period: periodTitle(lang, r.period),
    }),
  ];
  if (r.partial) out.push(t('traffic:report.partial'));
  if (r.total) {
    out.push(
      '',
      t('traffic:report.share.total', {
        down: formatBytes(r.total.rx),
        up: formatBytes(r.total.tx),
        sum: formatBytes(r.total.rx + r.total.tx),
      }),
    );
    const diff = changeText(change(r.total, r.previousTotal));
    if (diff && r.previousTotal) {
      out.push(
        t('traffic:report.share.previous', {
          period: periodTitle(lang, r.previous),
          sum: formatBytes(r.previousTotal.rx + r.previousTotal.tx),
          change: diff,
        }),
      );
    }
  }
  if (r.days?.length) {
    const busiest = r.days.reduce((a, b) => ((b.rx ?? 0) + (b.tx ?? 0) > (a.rx ?? 0) + (a.tx ?? 0) ? b : a));
    if ((busiest.rx ?? 0) + (busiest.tx ?? 0) > 0) {
      out.push(
        t('traffic:report.share.busiestDay', {
          day: formatDay(busiest.t, lang, { weekday: true }),
          bytes: formatBytes((busiest.rx ?? 0) + (busiest.tx ?? 0)),
        }),
      );
    }
  }
  if (r.topDevices?.length) {
    out.push('', t('traffic:report.topDevices'));
    r.topDevices.forEach((d, i) =>
      out.push(`${i + 1}. ${name(d.mac)} — ↓ ${formatBytes(d.rx)} · ↑ ${formatBytes(d.tx)}`),
    );
  }
  if (r.newDevices) {
    out.push('', t('traffic:report.share.newDevices', { count: r.newDevices.length }));
    for (const mac of r.newDevices.slice(0, 10)) out.push(`· ${name(mac)}`);
  }
  if (r.longestOnline?.length) {
    out.push('', t('traffic:report.longestOnline'));
    r.longestOnline.forEach((d, i) => out.push(`${i + 1}. ${name(d.mac)} — ${formatDuration(d.seconds, lang)}`));
  }
  if (r.topDomains?.length) {
    out.push('', t('traffic:report.topDomains'));
    r.topDomains.forEach((d, i) => out.push(`${i + 1}. ${d.name} (${d.count})`));
  }
  out.push('', t('traffic:report.share.footer'));
  return out.join('\n');
}
