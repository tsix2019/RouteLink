import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { Stack } from 'expo-router';
import type { ComponentProps } from 'react';
import { Platform } from 'react-native';

import { useTheme } from '@/ui/theme/ThemeProvider';

type StackOptions = NonNullable<ComponentProps<typeof Stack>['screenOptions']>;

// iOS 18 and earlier have no glass edge effect: a transparent bar would let content scroll under the title.
const LIQUID_GLASS = Platform.OS === 'ios' && isLiquidGlassAvailable();

/**
 * A stack inside a tab or a modal. iOS: native large-title header, transparent so iOS 26 renders its glass edge
 * effect (iOS 18 and earlier get a system blur instead). Android: no native header — Screen draws an iOS 26–style bar. Titles and header items are
 * set by each screen through <Screen title headerLeft headerRight>.
 */
export function AppStack() {
  const { colors } = useTheme();
  const screenOptions: StackOptions =
    Platform.OS === 'ios'
      ? {
          // An explicit grouped background: iOS would paint the system background (white) here,
          // and white cards would disappear on it in light mode.
          contentStyle: { backgroundColor: colors.background },
          headerLargeTitle: true,
          headerTransparent: true,
          ...(LIQUID_GLASS ? null : { headerBlurEffect: 'systemChromeMaterial' as const }),
          headerShadowVisible: false,
          headerLargeTitleShadowVisible: false,
          headerTintColor: colors.accent,
          headerTitleStyle: { color: colors.text },
          headerLargeTitleStyle: { color: colors.text },
        }
      : { contentStyle: { backgroundColor: colors.background }, headerShown: false, animation: 'slide_from_right' };
  return <Stack screenOptions={screenOptions} />;
}
