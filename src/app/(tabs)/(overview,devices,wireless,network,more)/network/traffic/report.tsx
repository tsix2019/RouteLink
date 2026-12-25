import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Share, StyleSheet, View } from 'react-native';

import {
  change,
  parsePeriodKey,
  periodOf,
  shiftPeriod,
  type ReportKind,
  type ReportPeriod,
  type TrafficReport,
} from '@/api/services/traffic-report';
import { AGENT_PAGE } from '@/features/agent/AgentGate';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { DeviceTrafficRow } from '@/features/traffic/DeviceTrafficRow';
import { useDeviceLabels } from '@/features/traffic/labels';
import { changeText, periodTitle, reportText } from '@/features/traffic/report-text';
import { serializeRange } from '@/features/traffic/timeRange';
import { useTrafficReport } from '@/hooks/report-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { BarChart, type Bar } from '@/ui/charts/BarChart';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { Icon, type IconName } from '@/ui/Icon';
import { HeaderButton, Screen } from '@/ui/Screen';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Segmented } from '@/ui/Segmented';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useTransitionDone } from '@/ui/transition';
import { formatDay, formatDayTime, formatNumericDay } from '@/utils/dates';
import { formatBytes, formatDuration } from '@/utils/format';

const KINDS: ReportKind[] = ['month', 'week'];
/** How far back the period buttons go. */
const BACK = { month: 24, week: 104 } as const;

/** Traffic report for a month or a week (`?period=month:2026-11-01`), from the plugin or nlbwmon / vnstat. */
export default function ReportScreen() {
  const t = useT();
  const lang = useLang();
  const params = useLocalSearchParams<{ period?: string }>();
  const [period, setPeriod] = useState<ReportPeriod>(
    () => parsePeriodKey(params.period) ?? periodOf('month', new Date()),
  );
  const [now] = useState(() => new Date());
  const current = periodOf(period.kind, now);
  const oldest = shiftPeriod(current, -BACK[period.kind]);
  const report = useTrafficReport(period);
  // The report waits for the slide-in to finish; its query starts now.
  const shown = useTransitionDone();
  const { router } = useActiveRouter();
  const label = useDeviceLabels();

  const share = () => {
    if (!report.data) return;
    void Share.share({
      message: reportText(t, lang, report.data, router?.name ?? 'OpenWrt', (mac) => label(mac).name),
    });
  };

  return (
    <Screen
      title={t('traffic:report.title')}
      headerRight={
        <HeaderButton
          icon="share"
          onPress={share}
          accessibilityLabel={t('traffic:report.share.action')}
          testID="report-share"
        />
      }
      onRefresh={() => report.refetch()}>
      <Segmented
        values={KINDS.map((k) => t(`traffic:report.${k}`))}
        selectedIndex={KINDS.indexOf(period.kind)}
        onChange={(e) => {
          const kind = KINDS[e.nativeEvent.selectedSegmentIndex];
          // The month the shown week is in, or the last week of the shown month (this one if current).
          const at = new Date(Math.min(period.end - 1, Math.floor(now.getTime() / 1000)) * 1000);
          setPeriod(periodOf(kind, kind === 'month' ? new Date(period.start * 1000) : at));
        }}
      />
      <View style={styles.nav}>
        <StepButton
          icon="chevronLeft"
          onPress={() => setPeriod(shiftPeriod(period, -1))}
          disabled={period.start <= oldest.start}
          accessibilityLabel={t('traffic:report.previousPeriod')}
          testID="report-prev"
        />
        <AppText variant="headline" testID="report-period">
          {periodTitle(lang, period)}
        </AppText>
        <StepButton
          icon="chevronRight"
          onPress={() => setPeriod(shiftPeriod(period, 1))}
          disabled={period.start >= current.start}
          accessibilityLabel={t('traffic:report.nextPeriod')}
          testID="report-next"
        />
      </View>
      {report.data && shown ? (
        <ReportBody report={report.data} />
      ) : report.data === null ? (
        <NoSource />
      ) : report.error ? (
        <ErrorState error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <View style={styles.loading}>
          <Skeleton height={120} radius={16} />
          <Skeleton height={190} radius={16} />
          <Skeleton height={240} radius={16} />
        </View>
      )}
    </Screen>
  );
}

function StepButton({
  icon,
  onPress,
  disabled,
  accessibilityLabel,
  testID,
}: {
  icon: IconName;
  onPress(): void;
  disabled: boolean;
  accessibilityLabel: string;
  testID: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={[styles.step, disabled && styles.stepOff]}
      testID={testID}>
      <Icon name={icon} size={22} color={colors.accent} />
    </Pressable>
  );
}

function NoSource() {
  const t = useT();
  const nav = useRouter();
  return (
    <EmptyState
      icon="chart"
      title={t('traffic:report.none.title')}
      message={t('traffic:report.none.message')}
      action={{ label: t('traffic:report.none.action'), onPress: () => nav.push(AGENT_PAGE) }}
    />
  );
}

function ReportBody({ report: r }: { report: TrafficReport }) {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const { colors } = useTheme();
  const label = useDeviceLabels();
  const plugin = r.sources.includes('plugin');
  const diff = changeText(change(r.total, r.previousTotal));
  const top = Math.max(1, ...(r.topDevices ?? []).map((d) => d.rx + d.tx));
  const bars: Bar[] = (r.days ?? []).map((d) => ({
    label: formatNumericDay(d.t),
    title: formatDay(d.t, lang, { weekday: true }),
    rx: d.rx,
    tx: d.tx,
  }));
  const range = serializeRange({ kind: 'custom', start: r.period.start, end: r.until });
  const nothing = r.total && r.total.rx + r.total.tx === 0;

  return (
    <>
      <GlassCard testID="report-totals" contentStyle={styles.card}>
        <View style={styles.totals}>
          <View style={styles.total}>
            <AppText variant="footnote" tone="secondary">
              {t('traffic:report.down')}
            </AppText>
            <AppText variant="title" style={{ color: colors.chartDown }}>
              {r.total ? formatBytes(r.total.rx) : '—'}
            </AppText>
          </View>
          <View style={styles.total}>
            <AppText variant="footnote" tone="secondary">
              {t('traffic:report.up')}
            </AppText>
            <AppText variant="title" style={{ color: colors.chartUp }}>
              {r.total ? formatBytes(r.total.tx) : '—'}
            </AppText>
          </View>
        </View>
        <AppText variant="subhead" tone="secondary" testID="report-change">
          {diff
            ? t('traffic:report.vsPrevious', { change: diff, period: periodTitle(lang, r.previous) })
            : t('traffic:report.noPrevious', { period: periodTitle(lang, r.previous) })}
        </AppText>
        {r.deviceCount !== null ? (
          <AppText variant="footnote" tone="tertiary">
            {t('traffic:report.deviceCount', { count: r.deviceCount })}
          </AppText>
        ) : null}
        {r.partial ? (
          <AppText variant="footnote" tone="tertiary">
            {t('traffic:report.partial')}
          </AppText>
        ) : null}
        {r.dataSince ? (
          <AppText variant="footnote" tone="tertiary">
            {t('traffic:report.dataSince', { time: formatDayTime(r.dataSince, lang) })}
          </AppText>
        ) : null}
        <AppText variant="caption" tone="tertiary">
          {t('traffic:report.sources.label', {
            sources: r.sources.map((s) => t(`traffic:report.sources.${s}`)).join(' + '),
          })}
        </AppText>
      </GlassCard>

      {nothing ? <EmptyState icon="chart" title={t('traffic:report.empty')} /> : null}

      {bars.length ? (
        <GlassCard title={t('traffic:report.daily')} icon="calendar" testID="report-daily">
          <BarChart bars={bars} />
        </GlassCard>
      ) : null}

      {r.topDevices?.length ? (
        <ListSection title={t('traffic:report.topDevices')}>
          {r.topDevices.map((d) => (
            <DeviceTrafficRow
              key={d.mac}
              label={label(d.mac)}
              rx={d.rx}
              tx={d.tx}
              share={(d.rx + d.tx) / top}
              onPress={
                plugin
                  ? () => nav.push(`/network/traffic/${encodeURIComponent(d.mac)}?range=${encodeURIComponent(range)}`)
                  : undefined
              }
            />
          ))}
        </ListSection>
      ) : null}

      {r.newDevices ? (
        <ListSection
          title={`${t('traffic:report.newDevices')} · ${r.newDevices.length}`}
          footer={r.sources.includes('nlbwmon') && !plugin ? t('traffic:report.newDevicesNlbw') : undefined}>
          {r.newDevices.length ? (
            r.newDevices.map((mac) => (
              <ListRow key={mac} title={label(mac).name} subtitle={label(mac).detail} icon={label(mac).icon} />
            ))
          ) : (
            <ListRow title={t('traffic:report.newDevicesNone')} icon="check" />
          )}
        </ListSection>
      ) : null}

      {r.longestOnline?.length ? (
        <ListSection title={t('traffic:report.longestOnline')}>
          {r.longestOnline.map((d) => (
            <ListRow
              key={d.mac}
              title={label(d.mac).name}
              icon={label(d.mac).icon}
              value={formatDuration(d.seconds, lang)}
            />
          ))}
        </ListSection>
      ) : null}

      {r.topDomains ? (
        <ListSection
          title={t('traffic:report.topDomains')}
          footer={
            r.dnsSample
              ? t(r.dnsSample.truncated ? 'traffic:report.dnsSample' : 'traffic:report.dnsSampleAll', {
                  count: r.dnsSample.records,
                  time: formatDayTime(r.dnsSample.since, lang),
                })
              : undefined
          }>
          {r.topDomains.map((d) => (
            <ListRow key={d.name} title={d.name} icon="globe" value={String(d.count)} />
          ))}
        </ListSection>
      ) : plugin ? (
        <AppText variant="footnote" tone="tertiary">
          {t('traffic:report.dnsOff')}
        </AppText>
      ) : null}

      {!plugin ? (
        <ListSection footer={t('traffic:report.limited')}>
          <ListRow
            title={t('traffic:report.pluginCta')}
            icon="plugin"
            chevron
            onPress={() => nav.push(AGENT_PAGE)}
          />
        </ListSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  card: { gap: spacing.s },
  totals: { flexDirection: 'row', gap: spacing.m },
  total: { flex: 1, gap: 2 },
  loading: { gap: spacing.m },
  step: { padding: spacing.s },
  stepOff: { opacity: 0.3 },
});
