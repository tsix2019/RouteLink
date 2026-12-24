import { StyleSheet, View } from 'react-native';

import { isAvailable } from '@/api/capabilities';
import { MissingPackage } from '@/features/remote/MissingPackage';
import { TailscaleSection } from '@/features/remote/TailscaleSection';
import { useRemoteActions } from '@/features/remote/useRemoteActions';
import { ZerotierSection } from '@/features/remote/ZerotierSection';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { useTailscale, useZerotier } from '@/hooks/remote-queries';
import { useCapabilities } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { Screen } from '@/ui/Screen';
import { spacing } from '@/ui/theme/tokens';

/** Remote access: Tailscale and ZeroTier on the router, each when its package is installed. */
export default function RemoteAccess() {
  const t = useT();
  const caps = useCapabilities();
  const hasTailscale = isAvailable(caps.data, 'remote.tailscale');
  const hasZerotier = isAvailable(caps.data, 'remote.zerotier');
  const tailscale = useTailscale(hasTailscale);
  const zerotier = useZerotier(hasZerotier);
  const actions = useRemoteActions();

  const refresh = async () => {
    await caps.refetch();
    await Promise.all([hasTailscale && tailscale.refetch(), hasZerotier && zerotier.refetch()]);
  };

  return (
    <Screen
      title={t('remote:title')}
      onRefresh={refresh}
      top={caps.data ? <ConnectionBanner error={caps.error} onRetry={() => void caps.refetch()} /> : null}>
      <AppText variant="footnote" tone="secondary" style={styles.note}>
        {t('remote:intro')}
      </AppText>
      {caps.data ? (
        <>
          {hasTailscale ? (
            <TailscaleSection query={tailscale} actions={actions} />
          ) : (
            <MissingPackage name="Tailscale" state={caps.data['remote.tailscale']} testID="remote-tailscale-missing" />
          )}
          {hasZerotier ? (
            <ZerotierSection query={zerotier} actions={actions} />
          ) : (
            <MissingPackage name="ZeroTier" state={caps.data['remote.zerotier']} testID="remote-zerotier-missing" />
          )}
        </>
      ) : caps.isError ? (
        <ErrorState error={caps.error} onRetry={() => void caps.refetch()} />
      ) : (
        <View style={styles.loading}>
          {[0, 1].map((i) => (
            <Skeleton key={i} height={160} radius={22} />
          ))}
        </View>
      )}
      {actions.confirm}
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
  note: { marginHorizontal: spacing.l },
});
