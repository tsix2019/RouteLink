import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RouterConnection } from '@/api/connection/types';
import {
  isNetworkId,
  joinZerotier,
  leaveZerotier,
  normalizeNetworkId,
  setZerotierEnabled,
  viaZerotier,
  type ZerotierNetwork,
  type ZerotierStatus,
} from '@/api/services/remote';
import { InfoLine } from '@/features/proxy/InfoLine';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { StatusDot } from '@/ui/Status';
import { TextField } from '@/ui/TextField';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { Toggle } from '@/ui/Toggle';

import { networkDot, zerotierDot, zerotierState } from './present';
import type { RemoteActions } from './useRemoteActions';

interface Props {
  query: { data?: ZerotierStatus; error: unknown; isError: boolean; refetch(): unknown };
  actions: RemoteActions;
}

/** ZeroTier: the switch, this node's id, the joined networks (leave on tap) and joining a new one. */
export function ZerotierSection({ query, actions }: Props) {
  const t = useT();
  const toast = useToast();
  const { router } = useActiveRouter();
  const [networkId, setNetworkId] = useState('');
  const [touched, setTouched] = useState(false);
  const s = query.data;

  if (!s) {
    return query.isError ? (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <Skeleton height={160} radius={22} />
    );
  }

  const state = zerotierState(s);
  const via = viaZerotier(router?.baseUrl ?? '', s.networks);
  const viaLine = (ids: string[]) => (ids.length ? [t('remote:viaThis', { name: 'ZeroTier' })] : []);

  const setEnabled = (on: boolean) => {
    const action = { run: (c: RouterConnection) => setZerotierEnabled(c, on), done: t('remote:saved') };
    if (on) actions.run(action);
    else
      actions.ask({
        ...action,
        title: t('remote:zerotier.confirmOff'),
        consequences: [t('remote:zerotier.consequenceOff'), ...viaLine(via)],
      });
  };

  const leave = (n: ZerotierNetwork) =>
    actions.ask({
      run: (c) => leaveZerotier(c, n.id),
      done: t('remote:zerotier.left'),
      title: t('remote:zerotier.confirmLeave', { name: n.name || n.id }),
      consequences: [t('remote:zerotier.consequenceLeave'), ...viaLine(via.filter((id) => id === n.id))],
    });

  const valid = isNetworkId(networkId);
  const join = () => {
    setTouched(true);
    if (!valid) return;
    const id = normalizeNetworkId(networkId);
    actions.run({
      run: (c) => joinZerotier(c, id),
      done: s.enabled ? t('remote:zerotier.joined') : t('remote:zerotier.joinedLater'),
      onDone: () => {
        setNetworkId('');
        setTouched(false);
      },
    });
  };

  return (
    <>
      <GlassCard contentStyle={styles.card} testID="remote-zerotier">
        <View style={styles.row}>
          <StatusDot status={zerotierDot(state)} />
          <View style={styles.flex}>
            <AppText variant="headline">ZeroTier</AppText>
            <AppText variant="footnote" tone="secondary" testID="remote-zerotier-state">
              {t(`remote:zerotier.state.${state}`)}
            </AppText>
          </View>
          <Toggle
            value={s.enabled}
            onValueChange={setEnabled}
            disabled={actions.busy}
            accessibilityLabel={t('remote:zerotier.service')}
          />
        </View>
        {s.nodeId || s.version ? (
          <View style={styles.lines}>
            {s.nodeId ? <InfoLine label={t('remote:zerotier.nodeId')} value={s.nodeId} /> : null}
            {s.version ? <InfoLine label={t('remote:version')} value={s.version} /> : null}
          </View>
        ) : null}
        {s.nodeId ? (
          <GlassButton
            label={t('remote:zerotier.copyNodeId')}
            icon="copy"
            compact
            onPress={() => void Clipboard.setStringAsync(s.nodeId!).then(() => toast(t('copied')))}
            testID="remote-zerotier-copy"
          />
        ) : null}
      </GlassCard>

      <ListSection title={t('remote:zerotier.networks')} footer={s.networks.length ? t('remote:zerotier.leaveHint') : undefined}>
        {s.networks.length ? (
          s.networks.map((n) => (
            <ListRow
              key={n.id}
              title={n.name || n.id}
              subtitle={[n.name ? n.id : null, t(`remote:zerotier.status.${n.status}`), ...n.addresses]
                .filter(Boolean)
                .join(' · ')}
              left={<StatusDot status={networkDot(n.status)} />}
              onPress={() => leave(n)}
              disabled={actions.busy}
              testID={`remote-network-${n.id}`}
            />
          ))
        ) : (
          <ListRow title={t('remote:zerotier.noNetworks')} />
        )}
      </ListSection>

      <GlassCard contentStyle={styles.card}>
        <TextField
          label={t('remote:zerotier.joinLabel')}
          value={networkId}
          onChangeText={setNetworkId}
          onBlur={() => setTouched(true)}
          placeholder="8056c2e21c000001"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={20}
          monospace
          error={touched && networkId !== '' && !valid ? t('remote:zerotier.invalidId') : undefined}
          testID="remote-zerotier-id"
        />
        <GlassButton
          label={t('remote:zerotier.join')}
          icon="plus"
          compact
          variant="primary"
          disabled={actions.busy || !valid}
          onPress={join}
          testID="remote-zerotier-join"
        />
      </GlassCard>
    </>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.m },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  flex: { flex: 1 },
  lines: { gap: spacing.xs },
});
