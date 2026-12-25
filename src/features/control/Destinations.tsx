import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { agentDestinations } from '@/api/services/agent-control';
import { AGENT_KEY } from '@/hooks/agent-queries';
import { useRouterQuery } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { DonutChart } from '@/ui/charts/DonutChart';
import { RankBars } from '@/ui/charts/RankBars';
import { Banner, EmptyState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Segmented } from '@/ui/Segmented';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useTransitionDone } from '@/ui/transition';
import { formatBytes } from '@/utils/format';

import { colorSlots, OTHER, rankDestinationsByApp, topWithOther, UNKNOWN } from './insights';
import { appOf } from './services';
import { ServiceIcon } from './ServiceIcon';

/** Apps in the share chart before the rest folds into "Other". */
const DONUT_SLICES = 5;

/** TR-8: shown instead of destinations while DNS logging is off. */
export function NeedsDns() {
  const t = useT();
  const nav = useRouter();
  return (
    <Banner
      tone="info"
      text={t('control:dest.needsDns')}
      action={{ label: t('control:dns.enable'), onPress: () => nav.push('/network/traffic/dns') }}
    />
  );
}

const pct = (share: number) => `${Math.round(share * 100)}%`;

/**
 * Destinations of a device ranked by traffic; `compact` for the top few on its traffic page. The full list
 * starts with the share of each app (a ring and bars) and lists by app or by domain.
 */
export function DestinationList({
  mac,
  start,
  end,
  limit = 100,
  compact,
}: {
  mac: string;
  start: number;
  end: number;
  limit?: number;
  compact?: boolean;
}) {
  const t = useT();
  const lang = useLang();
  const { colors } = useTheme();
  const [byApp, setByApp] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const q = useRouterQuery([AGENT_KEY, 'destinations', mac, start, end, limit], (c) =>
    agentDestinations(c, { mac, start, end, limit }),
  );
  // The chart and the rows wait for the slide-in to finish; the query starts now.
  const shown = useTransitionDone();
  if (!q.data || !shown) return <Skeleton height={compact ? 120 : 240} radius={16} />;
  if (!q.data.length) return compact ? null : <EmptyState icon="globe" title={t('control:dest.empty')} />;
  const total = q.data.reduce((s, d) => s + d.rx + d.tx, 0) || 1;
  const domainRows = q.data.map((d) => (
    <ListRow
      key={`${d.host ?? ''}-${d.ip}`}
      title={d.host ?? d.ip}
      subtitle={[d.host ? d.ip : t('control:dest.unknownHost'), t('control:dest.conns', { count: d.conns })].join(
        ' · ',
      )}
      value={`${formatBytes(d.rx + d.tx)} · ${pct((d.rx + d.tx) / total)}`}
      left={<ServiceIcon host={d.host} />}
    />
  ));
  if (compact) return <ListSection title={t('control:dest.top')}>{domainRows}</ListSection>;

  const apps = rankDestinationsByApp(q.data, lang, t('control:dest.unknownHost'));
  const slots = colorSlots(
    apps.slice(0, DONUT_SLICES).map((a) => a.key),
    colors.chartSeries.length,
  );
  const colorOf = (key: string) => {
    const slot = slots.get(key);
    return slot === undefined ? colors.textTertiary : colors.chartSeries[slot];
  };
  const slices = topWithOther(apps, DONUT_SLICES, t('control:insights.other'));
  const active = slices.some((s) => s.key === selected) ? selected : null;
  const activeSlice = slices.find((s) => s.key === active);
  const hostsOf = (key: string) => q.data.filter((d) => (d.host ? appOf(d.host, lang).key : UNKNOWN) === key);

  return (
    <>
      <GlassCard title={t('control:dest.share')} icon="chart" testID="dest-share">
        <View style={styles.share}>
          <DonutChart
            slices={slices.map((s) => ({ key: s.key, value: s.value, color: colorOf(s.key) }))}
            selected={active}
            centerValue={formatBytes(activeSlice ? activeSlice.value : total)}
            centerLabel={activeSlice ? activeSlice.label : t('control:dest.total')}
            accessibilityLabel={slices.map((s) => `${s.label} ${pct(s.share)}`).join(', ')}
            testID="dest-donut"
          />
          <View style={styles.legend}>
            <RankBars
              bars={slices.map((s) => ({
                key: s.key,
                label: s.label,
                value: s.value,
                valueText: `${formatBytes(s.value)} · ${pct(s.share)}`,
                color: colorOf(s.key),
                left:
                  s.key === OTHER ? (
                    <ServiceIcon fallback="more" size={22} />
                  ) : (
                    <ServiceIcon service={s.service} size={22} />
                  ),
              }))}
              selected={active}
              onSelect={setSelected}
            />
          </View>
        </View>
      </GlassCard>
      <Segmented
        values={[t('control:insights.byApp'), t('control:insights.byDomain')]}
        selectedIndex={byApp ? 0 : 1}
        onChange={(e) => setByApp(e.nativeEvent.selectedSegmentIndex === 0)}
      />
      <ListSection footer={t('control:dest.encryptedHint')}>
        {byApp
          ? apps.map((a) => {
              const hosts = hostsOf(a.key);
              return (
                <ListRow
                  key={a.key}
                  title={a.label}
                  subtitle={[
                    a.key === UNKNOWN ? null : t('control:dest.hosts', { count: hosts.length }),
                    t('control:dest.conns', { count: hosts.reduce((s, d) => s + d.conns, 0) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  value={`${formatBytes(a.value)} · ${pct(a.share)}`}
                  left={a.key === UNKNOWN ? <ServiceIcon /> : <ServiceIcon service={a.service} />}
                  detail={hosts.map((d) => `${d.host ?? d.ip} · ${formatBytes(d.rx + d.tx)}`)}
                />
              );
            })
          : domainRows}
      </ListSection>
    </>
  );
}

const styles = StyleSheet.create({
  share: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: spacing.l },
  legend: { flexGrow: 1, flexBasis: 220 },
});
