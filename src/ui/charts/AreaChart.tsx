import { useId, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, G, LinearGradient, Path, Stop } from 'react-native-svg';

import type { RatePoint } from '@/api/services/traffic';

import { useTheme } from '../theme/ThemeProvider';
import { areaPath, niceMax } from './area-path';

/** Download/upload rate history; the y-axis scales to the larger series. */
export function TrafficChart({
  series,
  height = 120,
  capacity = 60,
}: {
  series: readonly RatePoint[];
  height?: number;
  capacity?: number;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  // Left-pad with zeros so the chart scrolls in from the right as samples arrive.
  const pad = Math.max(0, capacity - series.length);
  const down = [...Array<number>(pad).fill(0), ...series.map((p) => p.rxBps)];
  const up = [...Array<number>(pad).fill(0), ...series.map((p) => p.txBps)];
  const max = niceMax(Math.max(...down, ...up, 1));
  const d = areaPath(down, width, height, max);
  const u = areaPath(up, width, height, max);

  return (
    <View style={{ height }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessibilityRole="image">
      {width > 0 ? (
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id="down" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={colors.chartDown} stopOpacity={0.35} />
              <Stop offset="1" stopColor={colors.chartDown} stopOpacity={0} />
            </LinearGradient>
            <LinearGradient id="up" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={colors.chartUp} stopOpacity={0.3} />
              <Stop offset="1" stopColor={colors.chartUp} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Path d={d.area} fill="url(#down)" />
          <Path d={d.line} stroke={colors.chartDown} strokeWidth={2} fill="none" />
          <Path d={u.area} fill="url(#up)" />
          <Path d={u.line} stroke={colors.chartUp} strokeWidth={2} fill="none" />
        </Svg>
      ) : null}
      <View style={[StyleSheet.absoluteFill, styles.grid]} pointerEvents="none">
        {[0, 1, 2].map((i) => (
          <View key={i} style={[styles.gridLine, { borderColor: colors.separator }]} />
        ))}
      </View>
    </View>
  );
}

/**
 * One live series on a fixed scale (0..max), e.g. CPU or memory percent. Like Sparkline, each sample takes
 * one of `capacity` slots and the newest sits at the right edge, so a fresh chart grows in from the right;
 * `align="left"` anchors the first sample at the left instead (a run of known length, like a speed test).
 */
export function LiveAreaChart({
  values,
  max,
  color,
  height = 44,
  capacity = 60,
  align = 'right',
  testID,
}: {
  values: readonly number[];
  max: number;
  color: string;
  height?: number;
  capacity?: number;
  align?: 'left' | 'right';
  testID?: string;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const gradient = `live${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  const shown = values.slice(-capacity);
  const span = shown.length > 1 ? (width * (shown.length - 1)) / Math.max(1, capacity - 1) : 0;
  const { line, area } = areaPath(shown, span, height - 1, max);
  return (
    <View
      style={[styles.live, { height, borderColor: colors.separator }]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={testID}>
      <View style={[styles.midLine, { top: height / 2, borderColor: colors.separator }]} pointerEvents="none" />
      {width > 0 && line ? (
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={color} stopOpacity={0.3} />
              <Stop offset="1" stopColor={color} stopOpacity={0.02} />
            </LinearGradient>
          </Defs>
          <G translateX={align === 'left' ? 0 : width - span} translateY={1}>
            <Path d={area} fill={`url(#${gradient})`} />
            <Path d={line} stroke={color} strokeWidth={1.75} fill="none" strokeLinejoin="round" />
          </G>
        </Svg>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { justifyContent: 'space-between' },
  gridLine: { borderTopWidth: StyleSheet.hairlineWidth },
  live: { borderBottomWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  midLine: { position: 'absolute', left: 0, right: 0, borderTopWidth: StyleSheet.hairlineWidth, opacity: 0.6 },
});
