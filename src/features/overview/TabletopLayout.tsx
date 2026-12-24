import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { Icon } from '@/ui/Icon';
import type { Fold } from '@/ui/layout/posture';
import { useTabBarSpace } from '@/ui/tabs/GlassTabBar';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

/** Height of the line naming the mode above the chart. */
const HINT_HEIGHT = 28;

/**
 * Tabletop mode: a foldable half open on a desk, fold across, like a small laptop. The overview becomes a
 * router console: `top` (live traffic) fills the half facing the user, nothing sits on the fold, and `bottom`
 * (status cards, quick actions) scrolls in the half lying on the desk, within thumb reach.
 */
export function TabletopLayout({
  hinge,
  top,
  bottom,
}: {
  hinge: NonNullable<Fold['hinge']>;
  top: (height: number) => ReactNode;
  bottom: ReactNode;
}) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const tabSpace = useTabBarSpace();
  const upper = Math.max(0, hinge.y);
  // What is left for the chart once the hint, the card's own header and legend and the padding are in.
  const chart = Math.max(80, upper - insets.top - HINT_HEIGHT - spacing.l * 2 - 120);
  return (
    <View style={styles.flex} testID="overview-tabletop">
      <View style={[styles.upper, { height: upper, paddingTop: insets.top + spacing.s }]}>
        <View style={styles.hint}>
          <Icon name="tablet" size={14} color={colors.textSecondary} />
          <AppText variant="footnote" tone="secondary" numberOfLines={1}>
            {t('overview:tabletop.hint')}
          </AppText>
        </View>
        {top(chart)}
      </View>
      {/* The fold itself: kept empty. */}
      <View style={{ height: hinge.height }} />
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.lower, { paddingBottom: spacing.xl + Math.max(tabSpace, insets.bottom) }]}>
        {bottom}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  upper: { paddingHorizontal: spacing.l, paddingBottom: spacing.l, justifyContent: 'flex-end', gap: spacing.s },
  hint: { height: HINT_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  lower: { padding: spacing.l, gap: spacing.l },
});
