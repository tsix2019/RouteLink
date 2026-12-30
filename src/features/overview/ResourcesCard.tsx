import { StyleSheet, View } from 'react-native';

import type { ResourcePoint } from '@/api/services/resources';
import type { SystemSnapshot } from '@/api/services/system';
import { RESOURCE_CAPACITY, useResources, type ResourceHistory } from '@/hooks/resource-queries';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { LiveAreaChart } from '@/ui/charts/AreaChart';
import { niceMax } from '@/ui/charts/area-path';
import { Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { radius, spacing } from '@/ui/theme/tokens';
import { formatBytes, formatPercent } from '@/utils/format';

/** Live CPU / memory / load charts for the overview; history builds up while the overview is open. */
export function ResourcesCard({ system, temperature }: { system?: SystemSnapshot; temperature?: number | null }) {
  const history = useResources();
  return <ResourcesView system={system} temperature={temperature} history={history} />;
}

export function ResourcesView({
  system,
  temperature,
  history,
}: {
  system?: SystemSnapshot;
  temperature?: number | null;
  history: ResourceHistory;
}) {
  const t = useT();
  const { colors } = useTheme();
  if (!system) {
    return (
      <GlassCard title={t('overview:resources.title')} icon="cpu">
        <View style={styles.skeleton}>
          <Skeleton width="60%" />
          <Skeleton />
          <Skeleton />
        </View>
      </GlassCard>
    );
  }
  const { series, cpuAvailable } = history;
  const latest = history.latest;
  // Until the first poll, show what the snapshot already knows.
  const memUsed = latest?.memUsed ?? system.memory?.used;
  const memTotal = latest?.memTotal ?? system.memory?.total;
  const load = latest?.load ?? system.load;
  const cores = system.cpuCores;

  const cpuValues = series.flatMap((p) => (p.cpu === null ? [] : [p.cpu * 100]));
  const loadValues = series.flatMap((p) => (p.load ? [p.load[0]] : []));
  // Load is drawn against the core count (a full core count reads as "busy"), stretched when it is exceeded.
  const loadMax = Math.max(cores ?? 1, niceMax(Math.max(0, ...loadValues)));
  const perCore = latest?.cores.length && latest.cores.length > 1 && latest.cores.length <= 8 ? latest.cores : null;

  const cpuRow =
    cpuAvailable === true ? (
      <MetricRow
        key="cpu"
        label={t('overview:resources.cpu')}
        value={latest?.cpu != null ? formatPercent(latest.cpu) : '—'}
        detail={
          perCore
            ? t('overview:resources.perCore', {
                values: perCore.map((c) => (c === null ? '—' : formatPercent(c))).join(' · '),
              })
            : undefined
        }
        color={colors.chartDown}
        values={cpuValues}
        max={100}
        testID="resources-cpu"
      />
    ) : null;
  const memoryRow = (
    <MetricRow
      key="memory"
      label={t('overview:resources.memory')}
      // Not reported by the router: a dash, never a made-up 0 %.
      value={memUsed !== undefined && memTotal ? formatPercent(memUsed / memTotal) : '—'}
      detail={memUsed !== undefined && memTotal ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : undefined}
      color={colors.chartUp}
      values={series.flatMap((p: ResourcePoint) => (p.memory === null ? [] : [p.memory * 100]))}
      max={100}
      testID="resources-memory"
    />
  );
  const loadRow = (
    <MetricRow
      key="load"
      label={t('overview:resources.load')}
      value={load ? load[0].toFixed(2) : '—'}
      detail={
        load
          ? t('overview:resources.loadDetail', {
              l1: load[0].toFixed(2),
              l5: load[1].toFixed(2),
              l15: load[2].toFixed(2),
            })
          : undefined
      }
      color={colors.success}
      values={loadValues}
      max={loadMax}
      testID="resources-load"
    />
  );
  // Without /proc/stat, load (against the core count) takes the CPU's place at the top.
  const rows = cpuAvailable === true ? [cpuRow, memoryRow, loadRow] : [loadRow, memoryRow];

  const root = system.storage.root;
  const disk = root?.total ? root.used / root.total : null;
  return (
    <GlassCard
      title={t('overview:resources.title')}
      icon="cpu"
      subtitle={cores ? t('overview:resources.cores', { count: cores }) : undefined}
      contentStyle={styles.content}
      testID="card-resources">
      {rows}
      {series.length < 2 ? (
        <AppText variant="footnote" tone="tertiary">
          {t('overview:resources.collecting')}
        </AppText>
      ) : null}
      {cpuAvailable === false ? (
        <AppText variant="footnote" tone="tertiary" testID="resources-load-fallback">
          {t('overview:resources.loadFallback')}
        </AppText>
      ) : null}
      {root && disk !== null ? (
        <View style={styles.storage} testID="resources-storage">
          <View style={styles.header}>
            <AppText variant="subhead" tone="secondary">
              {t('overview:resources.storage')}
            </AppText>
            <AppText variant="subhead" style={styles.value}>
              {formatPercent(disk)}
            </AppText>
          </View>
          <View style={[styles.bar, { backgroundColor: colors.fill }]}>
            <View
              style={[
                styles.barFill,
                {
                  width: `${Math.max(1, Math.min(100, disk * 100))}%`,
                  backgroundColor: disk > 0.9 ? colors.danger : disk > 0.75 ? colors.warning : colors.accent,
                },
              ]}
            />
          </View>
          <AppText variant="footnote" tone="secondary">
            {t('overview:resources.used', { used: formatBytes(root.used), total: formatBytes(root.total) })}
          </AppText>
        </View>
      ) : null}
      {typeof temperature === 'number' ? (
        <View style={styles.header}>
          <AppText variant="subhead" tone="secondary">
            {t('overview:resources.temperature')}
          </AppText>
          <AppText variant="subhead" style={styles.value}>{`${temperature.toFixed(1)} °C`}</AppText>
        </View>
      ) : null}
    </GlassCard>
  );
}

function MetricRow({
  label,
  value,
  detail,
  color,
  values,
  max,
  testID,
}: {
  label: string;
  value: string;
  detail?: string;
  color: string;
  values: readonly number[];
  max: number;
  testID: string;
}) {
  return (
    <View
      style={styles.row}
      testID={testID}
      accessible
      accessibilityLabel={detail ? `${label} ${value}, ${detail}` : `${label} ${value}`}>
      {/* Wraps under large font sizes rather than squeezing the label and value together. */}
      <View style={styles.header}>
        <AppText variant="subhead" tone="secondary">
          {label}
        </AppText>
        <AppText variant="headline" style={[styles.value, { color }]}>
          {value}
        </AppText>
      </View>
      {detail ? (
        <AppText variant="footnote" tone="tertiary">
          {detail}
        </AppText>
      ) : null}
      <LiveAreaChart values={values} max={max} color={color} capacity={RESOURCE_CAPACITY} />
    </View>
  );
}

const styles = StyleSheet.create({
  skeleton: { gap: spacing.s },
  content: { gap: spacing.l },
  row: { gap: spacing.xs },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    columnGap: spacing.s,
  },
  value: { fontVariant: ['tabular-nums'] },
  storage: { gap: spacing.xs },
  bar: { height: 6, borderRadius: radius.pill, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: radius.pill },
});
