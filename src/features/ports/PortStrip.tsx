import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { EthernetPort } from '@/api/services/ports';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { Icon } from '@/ui/Icon';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

import { linkSummary, portLabel, shortSpeed } from './labels';

/**
 * The router's ports side by side, like on its back panel: green when a cable is linked, grey when not,
 * the negotiated speed underneath. WAN gets an accent outline. Scrolls sideways when there are many.
 */
export function PortStrip({ ports, onPress }: { ports: EthernetPort[]; onPress: (p: EthernetPort) => void }) {
  const t = useT();
  const { colors } = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
      {ports.map((p) => {
        const linked = p.up && p.carrier;
        const speed = !linked
          ? t('network:ports.noLinkShort')
          : p.speedMbps
            ? shortSpeed(p.speedMbps)
            : t('network:ports.linkedShort');
        const name = portLabel(t, p);
        return (
          <Pressable
            key={p.id}
            accessibilityRole="button"
            accessibilityLabel={t('network:ports.tileLabel', { name, state: linkSummary(t, p) })}
            onPress={() => onPress(p)}
            style={({ pressed }) => [styles.tile, pressed && { opacity: 0.6 }]}
            testID={`port-tile-${p.id}`}>
            <AppText variant="caption" weight="600" tone={p.role.kind === 'wan' ? 'accent' : 'secondary'}>
              {name}
            </AppText>
            <View
              style={[
                styles.jack,
                { backgroundColor: linked ? colors.success : colors.fill },
                p.role.kind === 'wan' && { borderColor: colors.accent, borderWidth: 2 },
              ]}>
              <Icon name="ethernet" size={22} color={linked ? '#FFFFFF' : colors.textTertiary} />
            </View>
            <AppText variant="footnote" weight="600" tone={linked ? 'primary' : 'tertiary'}>
              {speed}
            </AppText>
            {linked && p.duplex === 'half' ? (
              <AppText variant="caption" tone="warning">
                {t('network:ports.halfShort')}
              </AppText>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  strip: { gap: spacing.m, paddingVertical: spacing.xs },
  tile: { alignItems: 'center', gap: spacing.xs, minWidth: 56 },
  jack: { width: 48, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
