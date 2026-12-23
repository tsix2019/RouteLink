import { Pressable, StyleSheet, View } from 'react-native';

import type { ProxyPlugin, ProxyStatus } from '@/api/services/proxy';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { StatusDot } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { Toggle } from '@/ui/Toggle';

import { InfoLine } from './InfoLine';
import { modeLabel, pluginName, runDot, runState } from './present';
import type { useProxyActions } from './useProxyActions';

interface Props {
  plugin: ProxyPlugin;
  status?: ProxyStatus;
  actions: ReturnType<typeof useProxyActions>;
  onOpen?: () => void;
}

/** One plugin: state, mode, node, its switch and the restart / subscription buttons. */
export function ProxyStatusCard({ plugin, status, actions, onOpen }: Props) {
  const t = useT();
  const { colors } = useTheme();
  const state = status ? runState(status) : 'unknown';
  const header = (
    <View style={styles.row}>
      <StatusDot status={status ? runDot(state) : 'unknown'} />
      <View style={styles.flex}>
        <AppText variant="headline">{pluginName(t, plugin)}</AppText>
        <AppText variant="footnote" tone="secondary" testID={`proxy-${plugin}-state`}>
          {t(`proxy:status.${state}`)}
        </AppText>
      </View>
      {status ? (
        <Toggle
          value={status.enabled}
          onValueChange={actions.setEnabled}
          disabled={actions.busy}
          accessibilityLabel={pluginName(t, plugin)}
        />
      ) : null}
      {onOpen ? <Icon name="chevronRight" size={18} color={colors.textTertiary} /> : null}
    </View>
  );
  return (
    <GlassCard contentStyle={styles.card} testID={`proxy-${plugin}`}>
      {onOpen ? (
        <Pressable onPress={onOpen} accessibilityRole="button" testID={`proxy-${plugin}-open`}>
          {header}
        </Pressable>
      ) : (
        header
      )}
      {status ? (
        <View style={styles.lines}>
          <InfoLine label={t('proxy:mode')} value={modeLabel(t, plugin, status.mode)} />
          <InfoLine label={t('proxy:node')} value={status.node ?? t('proxy:noNode')} />
          {status.config ? <InfoLine label={t('proxy:config')} value={status.config} /> : null}
        </View>
      ) : null}
      {status ? (
        <View style={styles.buttons}>
          <GlassButton
            label={t('proxy:restart')}
            icon="refresh"
            compact
            disabled={actions.busy || !status.enabled}
            onPress={actions.restart}
            style={styles.flex}
            testID={`proxy-${plugin}-restart`}
          />
          <GlassButton
            label={t('proxy:updateSubscription')}
            icon="download"
            compact
            disabled={actions.busy}
            onPress={actions.updateSubscription}
            style={styles.flex}
            testID={`proxy-${plugin}-subscribe`}
          />
        </View>
      ) : null}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.m },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  flex: { flex: 1 },
  lines: { gap: spacing.xs },
  buttons: { flexDirection: 'row', gap: spacing.s },
});
