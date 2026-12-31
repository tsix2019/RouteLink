import { LinearGradient } from 'expo-linear-gradient';
import { Stack, useIsFocused, useNavigation, useRoute, useRouter } from 'expo-router';
import { useState, type ReactNode, type RefObject } from 'react';
import {
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from './AppText';
import { GlassSurface } from './glass/GlassSurface';
import { Icon, type IconName } from './Icon';
import { useSideInsets, type SideInsets } from './layout/sideInsets';
import { MEDIUM_WIDTH, useWindowClass } from './layout/windowClass';
import { useRailSpace, useTabBarSpace } from './tabs/GlassTabBar';
import { useTheme } from './theme/ThemeProvider';
import { spacing } from './theme/tokens';

export interface ScreenProps {
  children: ReactNode;
  /** Large title that collapses into the navigation bar. Omit inside sheets (no navigation bar). */
  title?: string;
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
  /** Inside a tab: leave room for the Android floating tab bar (iOS insets automatically). */
  inTabs?: boolean;
  /** Pull to refresh; the spinner shows until the returned promise settles. */
  onRefresh?: () => unknown;
  /** Rendered above the content, e.g. a connection banner. */
  top?: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  /** For screens that scroll themselves, e.g. a log jumping to its end. */
  scrollRef?: RefObject<ScrollView | null>;
  onContentSizeChange?: (width: number, height: number) => void;
  onScrollBeginDrag?: () => void;
  /**
   * Large screens: pages laid out in Columns use the window's width. Others keep a readable width, centred
   * (a list stretched across a tablet lying down is hard to follow).
   */
  wide?: boolean;
}

/** Readable width of a page's content on a large screen, and the most a wide page spreads to. */
export const READABLE_WIDTH = 720;
export const WIDE_WIDTH = 1280;

/**
 * Room between a page's content and its sides: 16 dp, and 24 dp once the page itself is medium-sized or wider
 * (Material 3's margins; with 16 dp a tablet's right column sat almost on the edge). By the page's own width,
 * so a narrow pane (the device list beside a foldable's fold) keeps 16 dp.
 */
export function pageMargin(pageWidth: number): number {
  return pageWidth >= MEDIUM_WIDTH ? spacing.xl : spacing.l;
}

/**
 * The content's frame: a readable width on large screens, and clear of the sides where the window has insets
 * there (a phone on its side: the camera cutout, Android's navigation buttons).
 */
function useContentFrame(wide: boolean | undefined, pageWidth: number): ViewStyle[] {
  const { cls } = useWindowClass();
  const side = useSideInsets();
  const margin = pageMargin(pageWidth);
  const frame: ViewStyle[] = [];
  if (cls !== 'compact') {
    const max = (wide ? WIDE_WIDTH : READABLE_WIDTH) + side.left + side.right;
    frame.push({ width: '100%', maxWidth: max, alignSelf: 'center' });
  }
  if (side.left || side.right || margin !== spacing.l) frame.push(sidePadding(side, margin));
  return frame;
}

const sidePadding = (side: SideInsets, base: number): ViewStyle => ({
  paddingLeft: base + side.left,
  paddingRight: base + side.right,
});

const BAR_HEIGHT = 52;

/**
 * The spinner follows the user's pull only: background refetches and retries (e.g. while the
 * router is offline) must not keep it spinning.
 */
function usePullToRefresh(onRefresh?: () => unknown) {
  const [refreshing, setRefreshing] = useState(false);
  if (!onRefresh) return { refreshing: false, onRefresh: undefined };
  return {
    refreshing,
    onRefresh: () => {
      setRefreshing(true);
      void Promise.resolve(onRefresh())
        .catch(() => {})
        .finally(() => setRefreshing(false));
    },
  };
}
/** iOS 26 has no hairline under the bar: content fades out under a soft edge instead. */
const EDGE = 28;

/** '#RRGGBB' + alpha → '#RRGGBBAA'. */
function withAlpha(hex: string, alpha: number) {
  const a = Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex.slice(0, 7)}${a}`;
}

/**
 * Screen container. iOS: the native stack header (Liquid Glass on iOS 26) shows the title and items.
 * Android: an iOS 26–style bar drawn here — a large title in the content that, once scrolled away,
 * leaves a compact centred title on a glass bar; pushed screens get a round glass back button.
 */
export function Screen(props: ScreenProps) {
  if (Platform.OS === 'ios' || !props.title) return <NativeHeaderScreen {...props} />;
  return <GlassBarScreen {...props} />;
}

function NativeHeaderScreen({
  children,
  title,
  headerLeft,
  headerRight,
  inTabs = true,
  onRefresh,
  top,
  contentStyle,
  scrollRef,
  onContentSizeChange,
  onScrollBeginDrag,
  wide,
}: ScreenProps) {
  const { colors } = useTheme();
  const tabSpace = useTabBarSpace();
  const pull = usePullToRefresh(onRefresh);
  // Sheets and pages without a title (Android) sit right of the rail too; iOS has no rail.
  const { width: windowWidth } = useWindowDimensions();
  const frame = useContentFrame(wide, windowWidth - useRailSpace());
  const bottom = spacing.xl + (inTabs && Platform.OS === 'android' ? tabSpace : 0);
  return (
    <>
      {title ? (
        <Stack.Screen
          options={{
            title,
            headerLeft: headerLeft ? () => headerLeft : undefined,
            headerRight: headerRight ? () => headerRight : undefined,
          }}
        />
      ) : null}
      <ScrollView
        ref={scrollRef}
        onContentSizeChange={onContentSizeChange}
        onScrollBeginDrag={onScrollBeginDrag}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, frame, { paddingBottom: bottom }, contentStyle]}
        refreshControl={
          pull.onRefresh ? (
            <RefreshControl
              refreshing={pull.refreshing}
              onRefresh={pull.onRefresh}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          ) : undefined
        }>
        {top ? <View>{top}</View> : null}
        {children}
      </ScrollView>
    </>
  );
}

function GlassBarScreen({
  children,
  title,
  headerLeft,
  headerRight,
  inTabs = true,
  onRefresh,
  top,
  contentStyle,
  scrollRef,
  onContentSizeChange,
  onScrollBeginDrag,
  wide,
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  const side = useSideInsets();
  const { colors } = useTheme();
  const tabSpace = useTabBarSpace();
  const pull = usePullToRefresh(onRefresh);
  const navigation = useNavigation();
  const router = useRouter();
  // Back button when this screen is not the first in its stack. Use our own position, not the stack's
  // index: the root screen also renders while a pushed screen is on top. useIsFocused re-renders us
  // when we come back into focus.
  const route = useRoute();
  useIsFocused();
  const canGoBack = (navigation.getState()?.routes.findIndex((r) => r.key === route.key) ?? 0) > 0;
  const barHeight = insets.top + BAR_HEIGHT;
  const bg = colors.background;

  // Like UINavigationBar: the compact title is centred on screen when it fits, otherwise it slides
  // towards the free side, and it only truncates when the space between the bar items runs out.
  // The page's own width: right of the side rail on large screens, one pane of a split view.
  const { width: windowW } = useWindowDimensions();
  const railSpace = useRailSpace();
  const [measuredW, setMeasuredW] = useState<number | null>(null);
  const screenW = measuredW ?? windowW - railSpace;
  const frame = useContentFrame(wide, screenW);
  const [sides, setSides] = useState({ left: 0, right: 0 });
  const [titleW, setTitleW] = useState(0);
  const margin = pageMargin(screenW);
  const minX = margin + side.left + (sides.left ? sides.left + spacing.s : 0);
  const maxX = screenW - margin - side.right - (sides.right ? sides.right + spacing.s : 0);
  const titleWidth = Math.min(titleW, Math.max(0, maxX - minX));
  const titleX = Math.min(Math.max((screenW - titleWidth) / 2, minX), maxX - titleWidth);

  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.set(e.contentOffset.y);
  });
  const barBackground = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.get(), [4, 36], [0, 1], Extrapolation.CLAMP),
  }));
  const compactTitle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.get(), [28, 52], [0, 1], Extrapolation.CLAMP),
  }));
  const largeTitle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.get(), [0, 36], [1, 0], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(scrollY.get(), [-100, 0], [1.1, 1], Extrapolation.CLAMP) }],
  }));

  const left = canGoBack ? <BackButton onPress={() => router.back()} /> : headerLeft;

  return (
    <View style={styles.flex} onLayout={(e) => setMeasuredW(e.nativeEvent.layout.width)}>
      <Animated.ScrollView
        ref={scrollRef}
        onContentSizeChange={onContentSizeChange}
        onScrollBeginDrag={onScrollBeginDrag}
        onScroll={onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          frame,
          { paddingTop: barHeight, paddingBottom: spacing.xl + (inTabs ? tabSpace : 0) },
          contentStyle,
        ]}
        refreshControl={
          pull.onRefresh ? (
            <RefreshControl
              refreshing={pull.refreshing}
              onRefresh={pull.onRefresh}
              progressViewOffset={barHeight}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          ) : undefined
        }>
        <Animated.View style={[styles.largeTitle, largeTitle]}>
          <AppText variant="largeTitle" numberOfLines={1}>
            {title}
          </AppText>
        </Animated.View>
        {top ? <View>{top}</View> : null}
        {children}
      </Animated.ScrollView>

      <View style={[styles.bar, { height: barHeight + EDGE }]} pointerEvents="box-none">
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, barBackground]}>
          <LinearGradient
            colors={[withAlpha(bg, 0.97), withAlpha(bg, 0.9), withAlpha(bg, 0)]}
            locations={[0, barHeight / (barHeight + EDGE), 1]}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
        <View style={[styles.barRow, { marginTop: insets.top }, sidePadding(side, margin)]} pointerEvents="box-none">
          <AppText
            variant="headline"
            numberOfLines={1}
            style={styles.measure}
            onLayout={(e) => setTitleW(Math.ceil(e.nativeEvent.layout.width))}>
            {title}
          </AppText>
          <Animated.View
            pointerEvents="none"
            style={[styles.compactTitle, { left: titleX, width: titleWidth }, compactTitle]}>
            <AppText variant="headline" numberOfLines={1} align="center">
              {title}
            </AppText>
          </Animated.View>
          <View
            style={styles.side}
            onLayout={(e) => {
              const w = e.nativeEvent.layout.width;
              setSides((prev) => (prev.left === w ? prev : { ...prev, left: w }));
            }}>
            {left}
          </View>
          <View
            style={styles.side}
            onLayout={(e) => {
              const w = e.nativeEvent.layout.width;
              setSides((prev) => (prev.right === w ? prev : { ...prev, right: w }));
            }}>
            {headerRight}
          </View>
        </View>
      </View>
    </View>
  );
}

/**
 * Round bar button. Android: a glass circle drawn here. iOS: a plain icon — the native header puts
 * bar items on Liquid Glass itself.
 */
export function HeaderButton({
  icon,
  onPress,
  accessibilityLabel,
  testID,
}: {
  icon: IconName;
  onPress: () => void;
  accessibilityLabel: string;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={8}
      testID={testID}>
      {Platform.OS === 'ios' ? (
        <View style={styles.back}>
          <Icon name={icon} size={20} color={colors.text} />
        </View>
      ) : (
        <GlassSurface variant="pill" interactive style={styles.back}>
          <Icon name={icon} size={22} color={colors.text} />
        </GlassSurface>
      )}
    </Pressable>
  );
}

/** iOS 26 back button: a round glass button with a chevron. */
export function BackButton({ onPress }: { onPress: () => void }) {
  return <HeaderButton icon="chevronLeft" onPress={onPress} accessibilityLabel="back" />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.l, gap: spacing.l },
  largeTitle: { transformOrigin: 'left center', marginBottom: -spacing.s },
  bar: { position: 'absolute', top: 0, left: 0, right: 0 },
  barRow: {
    height: BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.l,
  },
  side: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  measure: { position: 'absolute', opacity: 0 },
  compactTitle: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
});
