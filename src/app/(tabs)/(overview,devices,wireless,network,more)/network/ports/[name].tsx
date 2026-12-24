import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { FeatureGate } from '@/features/capabilities/FeatureGate';
import { linkSummary, portDeviceName, portLabel } from '@/features/ports/labels';
import { usePortTraffic } from '@/hooks/port-queries';
import { useT } from '@/i18n';
import { useSettings } from '@/state/settings';
import { AppText } from '@/ui/AppText';
import { TrafficChart } from '@/ui/charts/AreaChart';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { InfoGrid } from '@/ui/InfoGrid';
import { Screen } from '@/ui/Screen';
import { StatusDot } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { formatBitRate, formatBytes, formatLinkSpeed } from '@/utils/format';

const count = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** One Ethernet port: link, membership, counters and live throughput from the counters' deltas. */
export default function PortDetail() {
  const t = useT();
  const { colors } = useTheme();
  const { name } = useLocalSearchParams<{ name: string }>();
  const id = name;
  const intervalSec = useSettings((s) => s.refreshIntervalSec);
  const traffic = usePortTraffic(id);
  const p = traffic.port;

  const body = () => {
    if (!traffic.data) {
      if (traffic.isError) return <ErrorState error={traffic.error} onRetry={() => void traffic.refetch()} />;
      return (
        <View style={styles.loading}>
          <Skeleton height={140} radius={22} />
          <Skeleton height={180} radius={22} />
        </View>
      );
    }
    if (!p) return <EmptyState icon="ethernet" title={t('network:ports.notFound')} />;
    const linked = p.up && p.carrier;
    const c = p.counters;
    return (
      <>
        <GlassCard
          title={t('network:ports.detail.link')}
          icon="ethernet"
          accessory={<StatusDot status={linked ? (p.duplex === 'half' ? 'warning' : 'online') : 'offline'} />}
          testID="port-link">
          <InfoGrid
            items={[
              { label: t('network:ports.detail.status'), value: linkSummary(t, p), wide: true },
              {
                label: t('network:ports.detail.speed'),
                value: linked
                  ? p.speedMbps
                    ? formatLinkSpeed(p.speedMbps)
                    : t('network:ports.unknownSpeed')
                  : undefined,
              },
              {
                label: t('network:ports.detail.duplex'),
                value: linked && p.duplex ? t(`network:ports.${p.duplex}`) : undefined,
              },
              {
                label: t('network:ports.detail.autoneg'),
                value:
                  p.autoneg === undefined
                    ? undefined
                    : p.autoneg
                      ? t('network:ports.detail.on')
                      : t('network:ports.detail.off'),
              },
              { label: t('network:ports.detail.device'), value: portDeviceName(t, p) },
              {
                label: t('network:ports.detail.switch'),
                value: p.switchPort ? `${p.switchPort.switch} · ${p.switchPort.port}` : undefined,
              },
              { label: t('network:ports.detail.mtu'), value: p.mtu ? String(p.mtu) : undefined },
              { label: t('network:ports.detail.mac'), value: p.mac, wide: true, selectable: true },
            ]}
          />
        </GlassCard>
        {p.bridge || p.interfaces.length ? (
          <GlassCard title={t('network:ports.detail.membership')} icon="network">
            <InfoGrid
              items={[
                { label: t('network:ports.detail.bridge'), value: p.bridge },
                {
                  label: t('network:ports.detail.interfaces'),
                  value: p.interfaces.map((i) => i.toUpperCase()).join(', ') || undefined,
                  wide: true,
                },
              ]}
            />
          </GlassCard>
        ) : null}
        {c ? (
          <>
            <GlassCard
              title={t('network:ports.detail.throughput')}
              icon="bolt"
              subtitle={t('network:ports.detail.interval', { seconds: intervalSec })}
              testID="port-traffic">
              <View style={styles.legend}>
                <Legend
                  color={colors.chartDown}
                  icon="down"
                  label={t('network:ports.detail.down')}
                  value={traffic.latest ? formatBitRate(traffic.latest.rxBps) : '—'}
                />
                <Legend
                  color={colors.chartUp}
                  icon="up"
                  label={t('network:ports.detail.up')}
                  value={traffic.latest ? formatBitRate(traffic.latest.txBps) : '—'}
                />
              </View>
              <TrafficChart series={traffic.series} />
              {traffic.series.length < 2 ? (
                <AppText variant="footnote" tone="tertiary">
                  {t('network:ports.detail.collecting')}
                </AppText>
              ) : null}
            </GlassCard>
            <GlassCard title={t('network:ports.detail.counters')} icon="chart" testID="port-counters">
              <InfoGrid
                items={[
                  { label: t('network:ports.detail.received'), value: formatBytes(c.rxBytes) },
                  { label: t('network:ports.detail.sent'), value: formatBytes(c.txBytes) },
                  { label: t('network:ports.detail.rxPackets'), value: count(c.rxPackets) },
                  { label: t('network:ports.detail.txPackets'), value: count(c.txPackets) },
                  { label: t('network:ports.detail.rxErrors'), value: count(c.rxErrors) },
                  { label: t('network:ports.detail.txErrors'), value: count(c.txErrors) },
                  { label: t('network:ports.detail.rxDropped'), value: count(c.rxDropped) },
                  { label: t('network:ports.detail.txDropped'), value: count(c.txDropped) },
                ]}
              />
            </GlassCard>
          </>
        ) : (
          <AppText variant="footnote" tone="secondary" style={styles.note}>
            {t('network:ports.detail.noCounters')}
          </AppText>
        )}
      </>
    );
  };

  return (
    <Screen title={p ? portLabel(t, p) : (id ?? '')} onRefresh={() => traffic.refetch()}>
      <FeatureGate feature="network.ports" icon="ethernet">
        {body()}
      </FeatureGate>
    </Screen>
  );
}

function Legend({ color, label, value, icon }: { color: string; label: string; value: string; icon: 'down' | 'up' }) {
  return (
    <View style={styles.legendItem}>
      <View style={styles.legendLabel}>
        <Icon name={icon} size={14} color={color} />
        <AppText variant="footnote" tone="secondary">
          {label}
        </AppText>
      </View>
      <AppText variant="title" style={{ color }}>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xl },
  legendItem: { gap: 2 },
  legendLabel: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  note: { marginHorizontal: spacing.l },
});
