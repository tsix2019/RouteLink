import { useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { AppText } from './AppText';
import { spacing } from './theme/tokens';

export interface InfoItem {
  label: string;
  value: string | undefined;
  /** Spans both columns (long values such as firmware strings). */
  wide?: boolean;
  selectable?: boolean;
}

/**
 * Narrowest a cell may get (at the default text size): a MAC address ("00:02:B3:2C:2B:7C") takes about
 * 135 dp at 15 sp. Android cuts selectable text off instead of ending it with "…", so a value must fit its cell.
 */
export const MIN_CELL = 150;

/** Two columns when each cell is at least MIN_CELL (scaled with the text size) wide, else one. */
export function infoColumns(width: number, fontScale = 1): 1 | 2 {
  return width / 2 >= MIN_CELL * Math.max(1, fontScale) ? 2 : 1;
}

/**
 * Label/value pairs in two columns, or one where that leaves the values too little room (a pane beside the
 * fold of a foldable, a narrow split). Items without a value are skipped.
 */
export function InfoGrid({ items, testID }: { items: InfoItem[]; testID?: string }) {
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState<number | null>(null);
  // Two columns until measured: the usual case, so most screens lay out once.
  const columns = width == null ? 2 : infoColumns(width, fontScale);
  return (
    <View style={styles.grid} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} testID={testID}>
      {items
        .filter((i) => i.value)
        .map((item) => (
          <View key={item.label} style={[styles.cell, (item.wide || columns === 1) && styles.wide]}>
            <AppText variant="footnote" tone="secondary">
              {item.label}
            </AppText>
            <AppText variant="subhead" weight="500" selectable={item.selectable} numberOfLines={item.wide ? 2 : 1}>
              {item.value}
            </AppText>
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.m },
  cell: { width: '50%', paddingRight: spacing.s, gap: 2 },
  wide: { width: '100%' },
});
