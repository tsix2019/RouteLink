import { StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { AppText } from '../AppText';
import { useTheme } from '../theme/ThemeProvider';

export interface Slice {
  key: string;
  value: number;
  color: string;
}

/** Gap between slices on the ring, in pixels (the card shows through). */
const GAP = 2;

/** Arc of each slice as [start, length] in pixels along the ring, starting at 12 o'clock. */
export function donutArcs(values: readonly number[], circumference: number): [number, number][] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (!total) return [];
  const shown = values.filter((v) => v > 0).length;
  let at = 0;
  return values.map((v) => {
    const len = (Math.max(0, v) / total) * circumference;
    const arc: [number, number] = [at, shown > 1 ? Math.max(0.5, len - GAP) : len];
    at += len;
    return arc;
  });
}

/**
 * Shares as a ring with a headline in the middle. Identity comes from the legend the caller draws next to
 * it (names and values), never from colour alone; `selected` dims the other slices.
 */
export function DonutChart({
  slices,
  centerValue,
  centerLabel,
  selected,
  size = 148,
  stroke = 20,
  testID,
  accessibilityLabel,
}: {
  slices: readonly Slice[];
  centerValue: string;
  centerLabel?: string;
  selected?: string | null;
  size?: number;
  stroke?: number;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const arcs = donutArcs(
    slices.map((s) => s.value),
    c,
  );
  return (
    <View
      style={{ width: size, height: size }}
      testID={testID}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}>
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.fill} strokeWidth={stroke} fill="none" />
        {slices.map((s, i) => {
          const arc = arcs[i];
          if (!arc || s.value <= 0) return null;
          const [start, len] = arc;
          return (
            <Circle
              key={s.key}
              cx={size / 2}
              cy={size / 2}
              r={r}
              stroke={s.color}
              strokeWidth={selected === s.key ? stroke + 4 : stroke}
              opacity={selected && selected !== s.key ? 0.35 : 1}
              fill="none"
              strokeDasharray={`${len} ${c - len}`}
              transform={`rotate(${(start / c) * 360 - 90} ${size / 2} ${size / 2})`}
            />
          );
        })}
      </Svg>
      <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
        <AppText variant="headline" numberOfLines={1} style={styles.text}>
          {centerValue}
        </AppText>
        {centerLabel ? (
          <AppText variant="caption" tone="secondary" numberOfLines={1} style={styles.text}>
            {centerLabel}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  text: { textAlign: 'center' },
});
