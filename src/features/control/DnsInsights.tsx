import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { agentDnsSample, type DnsRecord } from '@/api/services/agent-control';
import { useDeviceLabels } from '@/features/traffic/labels';
import { AGENT_KEY } from '@/hooks/agent-queries';
import { useRouterQuery } from '@/hooks/router-queries';
import { useLang, useT, type AppLanguage } from '@/i18n';
import { ActivityChart, type CountBucket } from '@/ui/charts/ActivityChart';
import { RankBars } from '@/ui/charts/RankBars';
import { StripTimeline, STRIP_PX } from '@/ui/charts/StripTimeline';
import { AppText } from '@/ui/AppText';
import { Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { Segmented } from '@/ui/Segmented';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useTransitionDone } from '@/ui/transition';
import { formatClock, formatDay, formatDayTime } from '@/utils/dates';

import { activity, colorSlots, columns, dnsKey, rank, timeline, type DnsGrouping } from './insights';
import { ServiceIcon } from './ServiceIcon';

const DAY = 86_400;
const TIMELINE_ROWS = 6;
const RANK_ROWS = 8;

/** "08:00–09:00", with the day when the range spans days, or just the day for whole-day buckets. */
export function bucketText(t: number, step: number, span: number, lang: AppLanguage): string {
  if (step >= DAY) return formatDay(t, lang);
  const from = span > DAY ? formatDayTime(t, lang) : formatClock(t);
  return `${from}–${formatClock(t + step)}`;
}

function modelOf(records: DnsRecord[], keyOf: (r: DnsRecord) => ReturnType<typeof dnsKey>, slots: number) {
  const ranking = rank(records, keyOf, () => 1);
  return {
    keyOf,
    ranking,
    slots: colorSlots(
      ranking.map((r) => r.key),
      slots,
    ),
    rows: timeline(records, keyOf, TIMELINE_ROWS),
  };
}

/**
 * TR-8 charts over the DNS log of a range: lookups per hour (or finer), a strip per app or device with a
 * tick at the second of each lookup, and the most looked-up apps. Tapping an app or device in either
 * shows only its lookups in the activity chart. Built from the newest records (agentDnsSample).
 */
export function DnsInsights({ mac, start, end, q }: { mac?: string; start: number; end: number; q?: string }) {
  const t = useT();
  const lang = useLang();
  const { colors } = useTheme();
  const label = useDeviceLabels();
  const [grouping, setGrouping] = useState<DnsGrouping>('app');
  const [selected, setSelected] = useState<string | null>(null);
  const [plotW, setPlotW] = useState(0);
  const sample = useRouterQuery(
    [AGENT_KEY, 'dns-sample', mac, start, end, q],
    (c) => agentDnsSample(c, { mac, start, end, q }),
    // While another search loads, the charts of the last one stay (the same device and range only).
    { placeholderData: (prev, key) => (key[2] === mac && key[3] === start && key[4] === end ? prev : undefined) },
  );
  const by: DnsGrouping = mac ? 'app' : grouping;
  const records = sample.data?.records;
  // The charts wait for the slide-in to finish; the query starts now.
  const shown = useTransitionDone();

  // A few milliseconds for 5000 records; not memoised so device names that load later show up.
  const model =
    shown &&
    records &&
    modelOf(records, (r) => dnsKey(r, by, lang, (m) => label(m).name), colors.chartSeries.length);

  if (!sample.data || !model) return <Skeleton height={200} radius={24} />;
  const { count, loadedFrom } = sample.data;
  if (!count) return null;
  const colorOf = (key: string) => {
    const slot = model.slots.get(key);
    return slot === undefined ? colors.textTertiary : colors.chartSeries[slot];
  };
  const active = selected && model.ranking.some((r) => r.key === selected) ? selected : null;
  const activeRow = active ? model.ranking.find((r) => r.key === active) : undefined;
  const times = active
    ? records!.filter((r) => model.keyOf(r).key === active).map((r) => r.ts)
    : records!.map((r) => r.ts);
  const act = activity(times, start, end, loadedFrom);
  const describe = (b: CountBucket, step: number) => {
    const when = bucketText(b.t, step, end - start, lang);
    const what = b.count === null ? t('control:insights.notLoaded') : t('control:insights.lookups', { count: b.count });
    return [when, activeRow?.label, what].filter(Boolean).join(' · ');
  };
  const icon = (key: string) =>
    key.startsWith('mac:') ? (
      <ServiceIcon fallback="devices" size={20} />
    ) : (
      <ServiceIcon service={model.ranking.find((r) => r.key === key)?.service} size={20} />
    );

  return (
    <>
      {mac ? null : (
        <Segmented
          values={[t('control:insights.byApp'), t('control:insights.byDevice')]}
          selectedIndex={grouping === 'app' ? 0 : 1}
          onChange={(e) => {
            setSelected(null);
            setGrouping(e.nativeEvent.selectedSegmentIndex === 1 ? 'device' : 'app');
          }}
        />
      )}
      <GlassCard
        title={t('control:insights.activity')}
        subtitle={
          activeRow
            ? `${activeRow.label} · ${t('control:dns.count', { count: times.length })}`
            : t('control:dns.count', { count })
        }
        icon="pulse"
        testID="dns-activity">
        <ActivityChart
          buckets={act.buckets}
          step={act.step}
          start={start}
          end={end}
          color={active ? colorOf(active) : colors.accent}
          describe={describe}
        />
        {loadedFrom > start ? (
          <AppText variant="footnote" tone="tertiary" style={styles.note}>
            {t('control:insights.partial', {
              loaded: records!.length,
              count,
              from: formatDayTime(loadedFrom, lang),
            })}
          </AppText>
        ) : null}
      </GlassCard>
      <GlassCard
        title={t('control:insights.timeline')}
        subtitle={t('control:insights.timelineHint')}
        icon="schedule"
        testID="dns-timeline">
        <StripTimeline
          rows={model.rows.map((r) => ({
            key: r.key,
            label: r.label,
            color: colorOf(r.key),
            left: icon(r.key),
            columns: columns(r.times, start, end, plotW, STRIP_PX),
          }))}
          start={start}
          end={end}
          selected={active}
          onSelect={setSelected}
          onPlotWidth={setPlotW}
        />
      </GlassCard>
      <GlassCard title={t('control:insights.ranking')} icon="chart" testID="dns-ranking">
        <RankBars
          bars={model.ranking.slice(0, RANK_ROWS).map((r) => ({
            key: r.key,
            label: r.label,
            value: r.value,
            valueText: t('control:insights.lookupsShare', { count: r.value, pct: Math.round(r.share * 100) }),
            color: colorOf(r.key),
            left: icon(r.key),
          }))}
          selected={active}
          onSelect={setSelected}
        />
      </GlassCard>
    </>
  );
}

const styles = StyleSheet.create({
  note: { marginTop: spacing.xs },
});
