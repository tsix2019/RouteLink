import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { CapabilityState } from '@/api/capabilities';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { StatusDot } from '@/ui/Status';
import { spacing } from '@/ui/theme/tokens';

/** A VPN this router lacks: names the package and leads to the package screen to install it. */
export function MissingPackage({ name, state, testID }: { name: string; state: CapabilityState; testID?: string }) {
  const t = useT();
  const nav = useRouter();
  const packages = state.status === 'missing-package' ? state.packages.join(', ') : '';
  return (
    <GlassCard contentStyle={styles.card} testID={testID}>
      <View style={styles.row}>
        <StatusDot status="offline" />
        <View style={styles.flex}>
          <AppText variant="headline">{name}</AppText>
          <AppText variant="footnote" tone="secondary">
            {t('remote:missing')}
          </AppText>
        </View>
      </View>
      <AppText variant="subhead" tone="secondary">
        {packages ? t('remote:missingHint', { packages }) : t('feature.unsupported')}
      </AppText>
      {packages ? (
        <GlassButton
          label={t('remote:openPackages')}
          icon="package"
          compact
          onPress={() => nav.push('/more/packages')}
          testID={testID ? `${testID}-install` : undefined}
        />
      ) : null}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.m },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  flex: { flex: 1 },
});
