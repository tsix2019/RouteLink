import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '../AppText';
import { useTheme } from '../theme/ThemeProvider';
import { spacing } from '../theme/tokens';

export interface RankBar {
  key: string;
  label: string;
  /** Shown at the end of the row, e.g. "1.2 GB · 34%". */
  valueText: string;
  value: number;
  color: string;
  /** Badge before the label. */
  left?: ReactNode;
}

/**
 * A ranking as horizontal bars: bar length against the biggest entry, label and value in text inks above
 * the bar. Tap a row to select it (tap again to clear).
 */
export function RankBars({
  bars,
  selected,
  onSelect,
  testID,
}: {
  bars: readonly RankBar[];
  selected?: string | null;
  onSelect?: (key: string | null) => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <View style={styles.list} testID={testID}>
      {bars.map((b) => {
        const dim = selected && selected !== b.key;
        return (
          <Pressable
            key={b.key}
            accessibilityRole="button"
            accessibilityState={{ selected: selected === b.key }}
            accessibilityLabel={`${b.label}, ${b.valueText}`}
            disabled={!onSelect}
            onPress={() => onSelect?.(selected === b.key ? null : b.key)}
            style={[styles.row, dim ? styles.dim : null]}>
            {b.left}
            <View style={styles.body}>
              <View style={styles.texts}>
                <AppText variant="subhead" numberOfLines={1} style={styles.label}>
                  {b.label}
                </AppText>
                <AppText variant="footnote" tone="secondary" numberOfLines={1}>
                  {b.valueText}
                </AppText>
              </View>
              <View style={[styles.track, { backgroundColor: colors.fill }]}>
                <View
                  style={[styles.bar, { backgroundColor: b.color, width: `${Math.max(1.5, (b.value / max) * 100)}%` }]}
                />
              </View>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.s },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.m, paddingVertical: 2 },
  dim: { opacity: 0.4 },
  body: { flex: 1, gap: 4 },
  texts: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.s },
  label: { flex: 1 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  bar: { height: 6, borderRadius: 3 },
});
