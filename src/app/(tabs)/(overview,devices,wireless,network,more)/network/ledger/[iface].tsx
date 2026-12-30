import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { deviceHref } from '@/features/devices/DeviceRow';
import { describeLedgerIssue, entrySources } from '@/features/dhcp-ledger/text';
import { useClients, useDhcpLedger } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { RingGauge } from '@/ui/charts/RingGauge';
import { Banner, EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { InfoGrid } from '@/ui/InfoGrid';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { formatPercent } from '@/utils/format';

/** DHCP ledger of one LAN interface: pool usage, then conflicts and notes, then every known address. */
export default function LedgerScreen() {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const { colors } = useTheme();
  const { iface } = useLocalSearchParams<{ iface: string }>();
  const ledger = useDhcpLedger();
  const clients = useClients();
  const pool = ledger.data?.pools.find((p) => p.iface === iface);
  const nameOf = (mac: string) =>
    clients.data?.find((c) => c.mac === mac)?.name ?? pool?.entries.find((e) => e.mac === mac)?.hostname ?? mac;

  const body = () => {
    if (!ledger.data) {
      if (ledger.isError) return <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} />;
      return (
        <View style={styles.loading}>
          <Skeleton height={140} radius={22} />
          <Skeleton height={200} radius={22} />
        </View>
      );
    }
    if (!pool) return <EmptyState icon="network" title={t('network:ledger.noPool')} />;
    // Conflicts first, notes after them.
    const issues = [...pool.issues, ...ledger.data.unplaced].sort(
      (a, b) => Number(a.level === 'info') - Number(b.level === 'info'),
    );
    return (
      <>
        {ledger.data.neighborsChecked ? null : <Banner tone="warning" text={t('network:ledger.noNeighbors')} />}
        <GlassCard
          title={t('network:ledger.pool')}
          subtitle={pool.iface.toUpperCase()}
          icon="pin"
          testID={`ledger-pool-${pool.iface}`}>
          <View style={styles.poolRow}>
            <RingGauge
              value={pool.usage ?? null}
              label={t('network:ledger.usage')}
              centerText={pool.usage === undefined ? '—' : formatPercent(pool.usage)}
            />
            <View style={styles.flex}>
              <InfoGrid
                items={[
                  {
                    label: t('network:ledger.range'),
                    value: `${pool.first} – ${pool.last}`,
                    wide: true,
                    selectable: true,
                  },
                  {
                    label: t('network:ledger.used'),
                    value: pool.dynamic
                      ? t('network:ledger.usedValue', { used: pool.used, size: pool.size })
                      : t('network:ledger.staticOnly'),
                    wide: true,
                  },
                  { label: t('network:ledger.leasetime'), value: pool.leasetime },
                  { label: t('network:ledger.subnet'), value: pool.subnet, selectable: true },
                ]}
              />
            </View>
          </View>
        </GlassCard>
        <ListSection title={t('network:ledger.issues')}>
          {issues.length ? (
            issues.map((issue) => (
              <ListRow
                key={`${issue.kind}-${issue.ip}-${issue.mac}`}
                icon={issue.level === 'danger' ? 'warning' : 'info'}
                iconColor={issue.level === 'danger' ? colors.danger : colors.accent}
                title={describeLedgerIssue(t, issue, nameOf)}
                testID={`ledger-issue-${issue.kind}-${issue.ip}`}
              />
            ))
          ) : (
            <ListRow icon="check" title={t('network:ledger.noIssues')} testID="ledger-no-issues" />
          )}
        </ListSection>
        <ListSection title={t('network:ledger.addresses')} footer={t('network:ledger.footer')}>
          {pool.entries.length ? (
            pool.entries.map((e) => (
              <ListRow
                key={`${e.ip}-${e.mac}`}
                title={e.ip}
                subtitle={entrySources(t, lang, e)}
                value={nameOf(e.mac)}
                detail={[e.mac]}
                // Every MAC here is in the device list too: getClients reads the same leases, neighbours
                // and host sections.
                chevron
                onPress={() => nav.push(deviceHref(e.mac))}
                testID={`ledger-entry-${e.ip}`}
              />
            ))
          ) : (
            <ListRow title={t('network:ledger.noAddresses')} />
          )}
        </ListSection>
      </>
    );
  };

  return <Screen title={t('network:ledger.title')}>{body()}</Screen>;
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
  poolRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.l },
  flex: { flex: 1 },
});
