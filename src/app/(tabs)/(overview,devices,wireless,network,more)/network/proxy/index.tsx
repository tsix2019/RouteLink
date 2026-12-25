import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { ProxyPlugin } from '@/api/services/proxy';
import { ProxyStatusCard } from '@/features/proxy/ProxyStatusCard';
import { useProxyActions } from '@/features/proxy/useProxyActions';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { useProxyPlugins, useProxyStatus } from '@/hooks/proxy-queries';
import { useCapabilities } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { Screen } from '@/ui/Screen';
import { spacing } from '@/ui/theme/tokens';

/** Proxy plugins found on the router (OpenClash, SSR Plus+, Passwall), one status card each. */
export default function ProxyPlugins() {
  const t = useT();
  const caps = useCapabilities();
  const plugins = useProxyPlugins();

  return (
    <Screen
      title={t('proxy:title')}
      onRefresh={() => caps.refetch()}
      top={caps.data ? <ConnectionBanner error={caps.error} onRetry={() => void caps.refetch()} /> : null}>
      {plugins ? (
        plugins.length ? (
          <>
            {plugins.map((p) => (
              <PluginCard key={p} plugin={p} />
            ))}
            <AppText variant="footnote" tone="secondary" style={styles.footer}>
              {t('proxy:footer')}
            </AppText>
          </>
        ) : (
          <EmptyState icon="shield" title={t('proxy:noneDetected')} message={t('proxy:noneDetectedHint')} />
        )
      ) : caps.isError ? (
        <ErrorState error={caps.error} onRetry={() => void caps.refetch()} />
      ) : (
        <View style={styles.loading}>
          {[0, 1].map((i) => (
            <Skeleton key={i} height={160} radius={22} />
          ))}
        </View>
      )}
    </Screen>
  );
}

function PluginCard({ plugin }: { plugin: ProxyPlugin }) {
  const nav = useRouter();
  const status = useProxyStatus(plugin);
  const actions = useProxyActions(plugin);
  return (
    <>
      {status.isError && !status.data ? (
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <ProxyStatusCard
          plugin={plugin}
          status={status.data}
          actions={actions}
          onOpen={() => nav.push(`/network/proxy/${plugin}`)}
        />
      )}
      {actions.confirm}
    </>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
  footer: { marginHorizontal: spacing.l },
});
