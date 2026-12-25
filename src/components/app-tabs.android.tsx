import { useSegments } from 'expo-router';
import { TabList, TabSlot, TabTrigger, Tabs } from 'expo-router/ui';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isTabRoot, tabHref, type TabName } from '@/features/navigation/tabs';
import { useT } from '@/i18n';
import { BlurTarget, BlurTargetProvider } from '@/ui/glass/BlurTarget';
import { SideInsetsHandled } from '@/ui/layout/sideInsets';
import { useWindowClass } from '@/ui/layout/windowClass';
import { GlassTabBar, GlassTabButton, railInset, setRailSpace, setTabBarVisible } from '@/ui/tabs/GlassTabBar';
import type { IconName } from '@/ui/Icon';
import { useTheme } from '@/ui/theme/ThemeProvider';

const TABS: {
  name: TabName;
  icon: IconName;
  label: 'tabs.overview' | 'tabs.devices' | 'tabs.wireless' | 'tabs.network' | 'tabs.more';
}[] = [
  { name: 'overview', icon: 'overview', label: 'tabs.overview' },
  { name: 'devices', icon: 'devices', label: 'tabs.devices' },
  { name: 'wireless', icon: 'wifi', label: 'tabs.wireless' },
  { name: 'network', icon: 'network', label: 'tabs.network' },
  { name: 'more', icon: 'more', label: 'tabs.more' },
];

/**
 * Android: headless tabs with a floating glass bar. The screens sit inside the blur target and the bar
 * outside it, so the bar blurs the content scrolling underneath without sampling itself.
 */
export default function AppTabs() {
  const t = useT();
  const { colors } = useTheme();
  const root = isTabRoot(useSegments() as string[]);
  // Large screens (a foldable opened, a tablet): a rail at the left that stays on every page, since it
  // costs no height. Phones: the floating bar, on the tabs' root pages only.
  const rail = useWindowClass().cls !== 'compact';
  const insets = useSafeAreaInsets();
  const railSpace = rail ? railInset(insets.left) : 0;
  useEffect(() => {
    setTabBarVisible(root && !rail);
    setRailSpace(railSpace);
    return () => {
      setTabBarVisible(true);
      setRailSpace(0);
    };
  }, [root, rail, railSpace]);
  return (
    <BlurTargetProvider>
      <Tabs style={styles.flex}>
        {/* The blur samples this view, so it carries the page background itself. It keeps the pages clear of
            the rail, and of the camera cutout and navigation buttons that a phone on its side has at a side. */}
        <BlurTarget
          style={[
            styles.flex,
            { backgroundColor: colors.background, paddingLeft: rail ? railSpace : insets.left, paddingRight: insets.right },
          ]}>
          <SideInsetsHandled>
            <TabSlot />
          </SideInsetsHandled>
        </BlurTarget>
        {/* TabList stays mounted (it registers the triggers); only its bar is hidden. */}
        <TabList asChild>
          <GlassTabBar hidden={!root && !rail} rail={rail}>
            {TABS.map((tab, index) => (
              <TabTrigger key={tab.name} name={`(${tab.name})`} href={tabHref(tab.name)} asChild>
                <GlassTabButton icon={tab.icon} label={t(tab.label)} index={index} />
              </TabTrigger>
            ))}
          </GlassTabBar>
        </TabList>
      </Tabs>
    </BlurTargetProvider>
  );
}

const styles = StyleSheet.create({ flex: { flex: 1 } });
