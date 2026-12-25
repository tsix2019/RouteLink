import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';

import { useLang } from '@/i18n';

import { AppText } from '../AppText';
import { useTheme } from '../theme/ThemeProvider';
import { spacing } from '../theme/tokens';
import { timeTicks } from './scale';

export interface StripRow {
  key: string;
  label: string;
  color: string;
  left?: ReactNode;
  /** [x in pixels of the plot, events in that column] (features/control/insights columns()). */
  columns: readonly [number, number][];
}

const ROW = 30;
const TICK_H = 16;
const AXIS = 18;
export const STRIP_LABEL_WIDTH = 112;
export const STRIP_PX = 2;

/** Darker ticks for busier columns: three levels, one path each, so thousands of events stay cheap. */
const LEVELS = [0.35, 0.65, 1] as const;

function paths(columns: readonly [number, number][], y: number): string[] {
  const max = Math.max(1, ...columns.map(([, c]) => c));
  const out = ['', '', ''];
  for (const [x, c] of columns) {
    const level = c / max > 0.66 ? 2 : c / max > 0.33 ? 1 : 0;
    out[level] += `M${x.toFixed(1)},${y}v${TICK_H}h${STRIP_PX - 0.5}v${-TICK_H}z`;
  }
  return out;
}

/**
 * One strip per row with a tick at the time of each event (a DNS lookup), on a shared time axis: when
 * each app or device was active. The plot is `width - STRIP_LABEL_WIDTH` wide; the caller merges events
 * into columns for that width (`onPlotWidth`). Tap a row to select it.
 */
export function StripTimeline({
  rows,
  start,
  end,
  selected,
  onSelect,
  onPlotWidth,
  testID,
}: {
  rows: readonly StripRow[];
  start: number;
  end: number;
  selected?: string | null;
  onSelect?: (key: string | null) => void;
  onPlotWidth: (width: number) => void;
  testID?: string;
}) {
  const lang = useLang();
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const plotW = Math.max(0, width - STRIP_LABEL_WIDTH);
  const height = rows.length * ROW + AXIS;
  const span = Math.max(1, end - start);
  const ticks = timeTicks(start, end, plotW, lang, 56);

  return (
    <View
      testID={testID}
      style={{ height }}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        setWidth(w);
        onPlotWidth(Math.max(0, w - STRIP_LABEL_WIDTH));
      }}>
      {plotW > 0 ? (
        <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
          {ticks.map((k) => {
            const x = STRIP_LABEL_WIDTH + ((k.t - start) / span) * plotW;
            return (
              <Line
                key={k.t}
                x1={x}
                x2={x}
                y1={0}
                y2={rows.length * ROW}
                stroke={colors.separator}
                strokeWidth={StyleSheet.hairlineWidth}
              />
            );
          })}
          {rows.map((r, i) => {
            const y = i * ROW + (ROW - TICK_H) / 2;
            const dim = selected && selected !== r.key ? 0.25 : 1;
            return (
              <Path
                key={r.key}
                d={`M${STRIP_LABEL_WIDTH},${y + TICK_H / 2}h${plotW}`}
                stroke={colors.fill}
                strokeWidth={TICK_H}
                opacity={dim}
              />
            );
          })}
          {rows.map((r, i) => {
            const y = i * ROW + (ROW - TICK_H) / 2;
            const dim = selected && selected !== r.key ? 0.25 : 1;
            return paths(
              r.columns.map(([x, c]) => [x + STRIP_LABEL_WIDTH, c] as [number, number]),
              y,
            ).map((d, level) =>
              d ? <Path key={`${r.key}-${level}`} d={d} fill={r.color} opacity={LEVELS[level] * dim} /> : null,
            );
          })}
        </Svg>
      ) : null}
      {rows.map((r, i) => (
        <Pressable
          key={r.key}
          accessibilityRole="button"
          accessibilityState={{ selected: selected === r.key }}
          accessibilityLabel={r.label}
          disabled={!onSelect}
          onPress={() => onSelect?.(selected === r.key ? null : r.key)}
          style={[styles.row, { top: i * ROW, opacity: selected && selected !== r.key ? 0.5 : 1 }]}>
          <View style={styles.label}>
            {r.left}
            <AppText variant="footnote" numberOfLines={1} style={styles.labelText}>
              {r.label}
            </AppText>
          </View>
        </Pressable>
      ))}
      {ticks.map((k) => (
        <AppText
          key={k.t}
          variant="caption"
          tone="tertiary"
          style={[
            styles.tick,
            {
              left: Math.min(width - 44, STRIP_LABEL_WIDTH + ((k.t - start) / span) * plotW - 22),
              top: rows.length * ROW + 2,
            },
          ]}>
          {k.label}
        </AppText>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { position: 'absolute', left: 0, right: 0, height: ROW, justifyContent: 'center' },
  label: { width: STRIP_LABEL_WIDTH - spacing.s, flexDirection: 'row', alignItems: 'center', gap: 6 },
  labelText: { flex: 1 },
  tick: { position: 'absolute', width: 44, textAlign: 'center' },
});
