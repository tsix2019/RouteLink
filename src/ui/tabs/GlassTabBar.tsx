import type { TabTriggerSlotProps } from 'expo-router/ui';
import {
  Children,
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type View as RNView, type ViewProps } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '../AppText';
import { GlassSurface } from '../glass/GlassSurface';
import { Icon, type IconName } from '../Icon';
import { useTheme } from '../theme/ThemeProvider';

export const TAB_BAR_HEIGHT = 64;
const BAR_MARGIN = 16;
const BAR_PADDING = 6;
/** The side rail on large screens: as wide as the bar is tall, one row per tab (see railRow). */
export const RAIL_WIDTH = TAB_BAR_HEIGHT + 12;
const RAIL_MARGIN = 12;

interface BarState {
  focused: SharedValue<number>;
  rail: boolean;
  /** Height of one tab in the rail. */
  row: number;
}

const BarContext = createContext<BarState | null>(null);

/**
 * Whether the floating bar is on screen. The bar hides on second- and third-level pages; the tab layout
 * (the only writer) publishes it here so screens and toasts can drop their bar clearance without
 * depending on the router.
 */
let barVisible = true;
const barListeners = new Set<() => void>();

export function setTabBarVisible(visible: boolean) {
  if (barVisible === visible) return;
  barVisible = visible;
  barListeners.forEach((l) => l());
}

export function useTabBarVisible(): boolean {
  return useSyncExternalStore(
    (l) => {
      barListeners.add(l);
      return () => void barListeners.delete(l);
    },
    () => barVisible,
    () => true,
  );
}

/**
 * Room the side rail takes at the left on large screens (0 without it). The tab layout publishes it; pages
 * are laid out right of it already, this is for what is measured against the window.
 */
let railSpace = 0;
const railListeners = new Set<() => void>();

export function setRailSpace(space: number) {
  if (railSpace === space) return;
  railSpace = space;
  railListeners.forEach((l) => l());
}

export function useRailSpace(): number {
  return useSyncExternalStore(
    (l) => {
      railListeners.add(l);
      return () => void railListeners.delete(l);
    },
    () => railSpace,
    () => 0,
  );
}

/**
 * Height of one tab in the rail: 64 dp, less on a phone on its side (about 390 dp tall, minus the status bar)
 * so that all the tabs still fit.
 */
export function railRow(windowHeight: number, insetTop: number, insetBottom: number, count: number) {
  const room = windowHeight - insetTop - insetBottom - RAIL_MARGIN * 2 - BAR_PADDING * 2;
  return Math.max(MIN_RAIL_ROW, Math.min(TAB_BAR_HEIGHT, Math.floor(room / Math.max(1, count))));
}
const MIN_RAIL_ROW = 44;

/** The left inset for pages when the rail is shown. */
export function railInset(leftInset: number) {
  return leftInset + RAIL_MARGIN + RAIL_WIDTH;
}

/** Bottom padding screens need so the floating bar does not cover their last rows. */
export function useTabBarSpace(): number {
  const insets = useSafeAreaInsets();
  const visible = useTabBarVisible();
  return visible ? TAB_BAR_HEIGHT + insets.bottom + BAR_MARGIN + 8 : insets.bottom;
}

/**
 * Floating capsule (Android). A glass "droplet" springs to the focused tab. With `rail` (large screens) it
 * stands upright at the left edge instead, like iPadOS's sidebar collapsed to icons.
 */
export const GlassTabBar = forwardRef<RNView, ViewProps & { children: ReactNode; hidden?: boolean; rail?: boolean }>(
  function GlassTabBar({ children, style, hidden, rail = false, ...rest }, ref) {
    const insets = useSafeAreaInsets();
    const { height: windowHeight } = useWindowDimensions();
    const { colors } = useTheme();
    const count = Children.count(children);
    const row = rail ? railRow(windowHeight, insets.top, insets.bottom, count) : TAB_BAR_HEIGHT;
    const focused = useSharedValue(0);
    const segment = useSharedValue(0);

    const droplet = useAnimatedStyle(() => {
      const offset = withSpring(focused.get() * segment.get(), { damping: 18, stiffness: 190, mass: 0.7 });
      return rail
        ? { height: segment.get(), transform: [{ translateY: offset }] }
        : { width: segment.get(), transform: [{ translateX: offset }] };
    });

    return (
      <BarContext.Provider value={{ focused, rail, row }}>
        <View
          pointerEvents={hidden ? 'none' : 'box-none'}
          style={[
            rail
              ? [styles.railWrap, { left: insets.left + RAIL_MARGIN, top: insets.top, bottom: insets.bottom }]
              : [styles.wrap, { bottom: insets.bottom + 8 }],
            hidden && styles.hidden,
          ]}>
          <GlassSurface
            variant="floating"
            radius={rail ? RAIL_WIDTH / 2 : TAB_BAR_HEIGHT / 2}
            style={rail ? [styles.rail, { height: count * row + BAR_PADDING * 2 }] : styles.bar}
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              segment.set(((rail ? height : width) - BAR_PADDING * 2) / Math.max(1, count));
            }}>
            <Animated.View style={[rail ? styles.railDroplet : styles.droplet, droplet]} pointerEvents="none">
              {/* iOS 26 marks the selected tab with a soft grey capsule. */}
              <View style={[styles.dropletFill, { backgroundColor: colors.fill }]} />
            </Animated.View>
            {/* TabList's own style is a row; the rail must win over it. */}
            <View ref={ref} style={rail ? [style, styles.column] : [styles.row, style]} {...rest}>
              {children}
            </View>
          </GlassSurface>
        </View>
      </BarContext.Provider>
    );
  },
);

type ButtonProps = TabTriggerSlotProps & { icon: IconName; label: string; index: number };

export const GlassTabButton = forwardRef<RNView, ButtonProps>(function GlassTabButton(
  // The trigger's own style would replace ours (row layout, no centring): drop it.
  { icon, label, index, isFocused, style: _triggerStyle, ...pressable },
  ref,
) {
  const { colors } = useTheme();
  const bar = useContext(BarContext);
  useEffect(() => {
    if (isFocused) bar?.focused.set(index);
  }, [isFocused, index, bar]);
  const color = isFocused ? colors.accent : colors.textSecondary;
  return (
    <Pressable
      ref={ref}
      accessibilityRole="tab"
      accessibilityState={{ selected: !!isFocused }}
      accessibilityLabel={label}
      style={bar?.rail ? [styles.railButton, { height: bar.row }] : styles.button}
      {...pressable}>
      <Icon name={icon} size={24} color={color} />
      <AppText variant="caption" weight={isFocused ? '600' : '400'} style={{ color, fontSize: 11 }} numberOfLines={1}>
        {label}
      </AppText>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  hidden: { display: 'none' },
  wrap: { position: 'absolute', left: BAR_MARGIN, right: BAR_MARGIN },
  bar: { height: TAB_BAR_HEIGHT, padding: BAR_PADDING, justifyContent: 'center' },
  row: { flexDirection: 'row', flex: 1 },
  droplet: { position: 'absolute', top: BAR_PADDING, bottom: BAR_PADDING, left: BAR_PADDING },
  dropletFill: { flex: 1, borderRadius: 999 },
  button: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  railWrap: { position: 'absolute', justifyContent: 'center' },
  rail: { width: RAIL_WIDTH, padding: BAR_PADDING },
  column: { flex: 1, flexDirection: 'column', justifyContent: 'flex-start' },
  railDroplet: { position: 'absolute', left: BAR_PADDING, right: BAR_PADDING, top: BAR_PADDING },
  railButton: { height: TAB_BAR_HEIGHT, alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: 2 },
});
