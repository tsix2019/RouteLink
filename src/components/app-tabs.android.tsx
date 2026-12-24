import { useSegments } from 'expo-router';
import { TabList, TabSlot, TabTrigger, Tabs } from 'expo-router/ui';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';

import { isTabRoot, tabHref, type TabName } from '@/features/navigation/tabs';
import { useT } from '@/i18n';
import { BlurTarget, BlurTargetProvider } from '@/ui/glass/BlurTarget';
import { GlassTabBar, GlassTabButton, setTabBarVisible } from '@/ui/tabs/GlassTabBar';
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
  useEffect(() => {
    setTabBarVisible(root);
    return () => setTabBarVisible(true);
  }, [root]);
  return (
    <BlurTargetProvider>
      <Tabs style={styles.flex}>
        {/* The blur samples this view, so it carries the page background itself. */}
        <BlurTarget style={[styles.flex, { backgroundColor: colors.background }]}>
          <TabSlot />
        </BlurTarget>
        {/* TabList stays mounted (it registers the triggers); only its bar is hidden. */}
        <TabList asChild>
          <GlassTabBar hidden={!root}>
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
