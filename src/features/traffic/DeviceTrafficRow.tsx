import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { AppText } from '@/ui/AppText';
import { Sparkline } from '@/ui/charts/Sparkline';
import { Icon } from '@/ui/Icon';
import { valueTiming } from '@/ui/motion';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { formatBitRate, formatBytes } from '@/utils/format';

import type { DeviceLabel } from './labels';

function DeviceIcon({ label }: { label: DeviceLabel }) {
  const { colors } = useTheme();
  const on = label.online !== false;
  return (
    <View style={[styles.icon, { backgroundColor: on ? colors.accent : colors.separator }]}>
      <Icon name={label.icon} size={17} color={on ? colors.accentText : colors.textSecondary} />
    </View>
  );
}

/** Ranking row: device, its download and upload in the range, and its share of the total as a bar. */
export function DeviceTrafficRow({
  label,
  rx,
  tx,
  share,
  onPress,
}: {
  label: DeviceLabel;
  rx: number;
  tx: number;
  /** 0..1 of the largest value in the list. */
  share: number;
  onPress?: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      testID={`traffic-${label.mac}`}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.fill : 'transparent' }]}>
      <DeviceIcon label={label} />
      <View style={styles.body}>
        <View style={styles.line}>
          <AppText variant="body" numberOfLines={1} style={styles.name}>
            {label.name}
          </AppText>
          <AppText variant="subhead" style={{ color: colors.chartDown }}>{`↓ ${formatBytes(rx)}`}</AppText>
        </View>
        <View style={styles.line}>
          <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.name}>
            {label.detail}
          </AppText>
          <AppText variant="footnote" style={{ color: colors.chartUp }}>{`↑ ${formatBytes(tx)}`}</AppText>
        </View>
        <ShareBar share={share} color={colors.chartDown} track={colors.fill} />
      </View>
    </Pressable>
  );
}

/** The share bar grows or shrinks to a new value (another sort, more data) instead of jumping. */
function ShareBar({ share, color, track }: { share: number; color: string; track: string }) {
  const pct = Math.max(1, Math.min(100, share * 100));
  const width = useSharedValue(pct);
  useEffect(() => {
    width.set(withTiming(pct, valueTiming));
  }, [pct, width]);
  const bar = useAnimatedStyle(() => ({ width: `${width.get()}%` }));
  return (
    <View style={[styles.track, { backgroundColor: track }]}>
      <Animated.View style={[styles.bar, { backgroundColor: color }, bar]} />
    </View>
  );
}

/** Live row: current rates and the last minute of download as a sparkline. */
export function LiveTrafficRow({
  label,
  rxBps,
  txBps,
  history,
  onPress,
}: {
  label: DeviceLabel;
  rxBps: number;
  txBps: number;
  history: readonly number[];
  onPress?: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      testID={`live-${label.mac}`}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.fill : 'transparent' }]}>
      <DeviceIcon label={label} />
      <View style={styles.body}>
        <AppText variant="body" numberOfLines={1}>
          {label.name}
        </AppText>
        <View style={styles.rates}>
          <AppText variant="footnote" style={{ color: colors.chartDown }}>{`↓ ${formatBitRate(rxBps)}`}</AppText>
          <AppText variant="footnote" style={{ color: colors.chartUp }}>{`↑ ${formatBitRate(txBps)}`}</AppText>
        </View>
      </View>
      <Sparkline values={history} width={84} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.m,
    paddingHorizontal: spacing.l,
    paddingVertical: spacing.m,
  },
  icon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, gap: 3 },
  line: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.s },
  name: { flex: 1 },
  track: { height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 2 },
  bar: { height: 4, borderRadius: 2 },
  rates: { flexDirection: 'row', gap: spacing.m },
});
