import { useState, type ReactNode } from 'react';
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
/** First guess at the card around the chart (header, legend, padding); measured after the first layout. */
const CARD_GUESS = 150;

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
  // The card's own header, legend and padding, measured: a guess would let the card overflow upwards (under
  // the status bar) or leave a gap above the fold.
  const [card, setCard] = useState(CARD_GUESS);
  // What is left for the chart once the inset, the hint, the gaps and the card around it are in.
  const room = upper - insets.top - spacing.s - HINT_HEIGHT - spacing.s - spacing.l;
  const chart = Math.max(80, Math.floor(room - card));
  return (
    <View style={styles.flex} testID="overview-tabletop">
      <View style={[styles.upper, { height: upper, paddingTop: insets.top + spacing.s }]}>
        <View style={styles.hint}>
          <Icon name="tablet" size={14} color={colors.textSecondary} />
          <AppText variant="footnote" tone="secondary" numberOfLines={1}>
            {t('overview:tabletop.hint')}
          </AppText>
        </View>
        <View
          onLayout={(e) => {
            const measured = e.nativeEvent.layout.height - chart;
            if (Math.abs(measured - card) > 1) setCard(measured);
          }}>
          {top(chart)}
        </View>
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
