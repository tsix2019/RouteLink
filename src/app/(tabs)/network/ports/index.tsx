import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { EthernetPort } from '@/api/services/ports';
import { FeatureGate } from '@/features/capabilities/FeatureGate';
import { linkSummary, portDeviceName, portLabel } from '@/features/ports/labels';
import { PortStrip } from '@/features/ports/PortStrip';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { usePorts } from '@/hooks/port-queries';
import { useT } from '@/i18n';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { StatusDot } from '@/ui/Status';
import { spacing } from '@/ui/theme/tokens';

/** NW-4: the router's physical Ethernet ports, as a back-panel strip and as a list. */
export default function Ports() {
  const t = useT();
  const nav = useRouter();
  const ports = usePorts();
  const open = (p: EthernetPort) => nav.push(`/network/ports/${encodeURIComponent(p.id)}`);

  return (
    <Screen
      title={t('network:ports.title')}
      onRefresh={() => ports.refetch()}
      top={
        ports.data ? (
          <ConnectionBanner error={ports.error} onRetry={() => void ports.refetch()} updatedAt={ports.dataUpdatedAt} />
        ) : null
      }>
      <FeatureGate feature="network.ports" icon="ethernet">
        {ports.data ? (
          ports.data.length ? (
            <>
              <GlassCard>
                <PortStrip ports={ports.data} onPress={open} />
              </GlassCard>
              <ListSection title={t('network:ports.all')} footer={t('network:ports.footer')}>
                {ports.data.map((p) => {
                  const label = portLabel(t, p);
                  const device = portDeviceName(t, p);
                  return (
                    <ListRow
                      key={p.id}
                      title={label}
                      subtitle={[label !== device ? device : undefined, linkSummary(t, p)].filter(Boolean).join(' · ')}
                      left={
                        <StatusDot
                          status={p.up && p.carrier ? (p.duplex === 'half' ? 'warning' : 'online') : 'offline'}
                        />
                      }
                      chevron
                      onPress={() => open(p)}
                      testID={`port-${p.id}`}
                    />
                  );
                })}
              </ListSection>
            </>
          ) : (
            <EmptyState icon="ethernet" title={t('network:ports.empty')} />
          )
        ) : ports.isError ? (
          <ErrorState error={ports.error} onRetry={() => void ports.refetch()} />
        ) : (
          <View style={styles.loading}>
            <Skeleton height={110} radius={22} />
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} height={52} radius={14} />
            ))}
          </View>
        )}
      </FeatureGate>
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.s },
});
