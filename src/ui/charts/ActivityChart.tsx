import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Line, Rect } from 'react-native-svg';

import { useLang } from '@/i18n';

import { AppText } from '../AppText';
import { useTheme } from '../theme/ThemeProvider';
import { timeTicks } from './scale';

const AXIS = 18;

export interface CountBucket {
  /** Start, epoch seconds. */
  t: number;
  /** null: no data for this bucket (drawn as a dashed box). */
  count: number | null;
}

/** A round axis maximum: 1, 2, 5 × 10^n. */
export function niceCount(max: number): number {
  if (max <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 5, 10].find((m) => m * p >= max) ?? 10) * p;
}

/**
 * Counts per time bucket (lookups per hour, say) as bars over the range, with clock ticks below. Tap a bar
 * to read it; `describe` words the readout ("08:00–09:00 · 42 lookups").
 */
export function ActivityChart({
  buckets,
  step,
  start,
  end,
  color,
  describe,
  height = 140,
  testID,
}: {
  buckets: readonly CountBucket[];
  step: number;
  start: number;
  end: number;
  color?: string;
  describe: (bucket: CountBucket, step: number) => string;
  height?: number;
  testID?: string;
}) {
  const lang = useLang();
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const plotH = height - AXIS;
  const max = niceCount(Math.max(1, ...buckets.map((b) => b.count ?? 0)));
  const first = buckets[0]?.t ?? start;
  const last = (buckets[buckets.length - 1]?.t ?? end) + step;
  const span = Math.max(1, last - first);
  const x = (t: number) => ((t - first) / span) * width;
  const slot = buckets.length ? width / buckets.length : 0;
  const gap = slot > 6 ? 2 : slot > 3 ? 1 : 0;
  const ticks = timeTicks(Math.max(first, start), Math.min(last, end), width, lang).filter(
    (k) => x(k.t) >= 0 && x(k.t) <= width,
  );
  const shown = selected !== null ? buckets[selected] : undefined;

  return (
    <View testID={testID}>
      <View style={styles.readout}>
        <AppText variant={shown ? 'footnote' : 'caption'} tone={shown ? 'secondary' : 'tertiary'} numberOfLines={1}>
          {shown ? describe(shown, step) : String(max)}
        </AppText>
      </View>
      <View style={{ height }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width > 0 ? (
          <Svg width={width} height={height}>
            {[0, 0.5, 1].map((f) => (
              <Line
                key={f}
                x1={0}
                x2={width}
                y1={f * plotH}
                y2={f * plotH}
                stroke={colors.separator}
                strokeWidth={StyleSheet.hairlineWidth}
              />
            ))}
            {buckets.map((b, i) => {
              const left = x(b.t) + gap / 2;
              const w = Math.max(1, slot - gap);
              if (b.count === null)
                return (
                  <Rect
                    key={b.t}
                    x={left}
                    y={plotH - 6}
                    width={w}
                    height={6}
                    fill="none"
                    stroke={colors.textTertiary}
                    strokeDasharray="2 2"
                  />
                );
              const h = (b.count / max) * plotH;
              return b.count > 0 ? (
                <Rect
                  key={b.t}
                  x={left}
                  y={plotH - h}
                  width={w}
                  height={h}
                  rx={Math.min(3, w / 2)}
                  fill={color ?? colors.accent}
                  opacity={selected !== null && selected !== i ? 0.35 : 1}
                />
              ) : null;
            })}
          </Svg>
        ) : null}
        {ticks.map((k) => (
          <AppText
            key={k.t}
            variant="caption"
            tone="tertiary"
            style={[styles.tick, { left: Math.min(width - 44, Math.max(0, x(k.t) - 22)), top: plotH + 3 }]}>
            {k.label}
          </AppText>
        ))}
        <View style={[StyleSheet.absoluteFill, styles.hits, { bottom: AXIS }]}>
          {buckets.map((b, i) => (
            <Pressable
              key={b.t}
              style={styles.hit}
              accessibilityRole="button"
              accessibilityLabel={describe(b, step)}
              onPress={() => setSelected(selected === i ? null : i)}
            />
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  readout: { minHeight: 18, marginBottom: 4 },
  tick: { position: 'absolute', width: 44, textAlign: 'center' },
  hits: { flexDirection: 'row' },
  hit: { flex: 1 },
});
