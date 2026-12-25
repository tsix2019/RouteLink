import { Stack, Tabs, router } from 'expo-router';
import * as forks from 'expo-router/build/fork/getStateFromPath-forks';
import { act, renderRouter } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { unstable_settings } from '@/app/(tabs)/(overview,devices,wireless,network,more)/_layout';

import { tabHref } from './tabs';

// patches/expo-router+*.patch: expo-router rebuilt and re-sorted every route config on each navigation, which
// with every page in all five tabs made opening a page and going back stutter on phones. The patch keeps one set
// per tab group. These tests fail if the patch is missing (an expo-router upgrade without a new patch).

const Page = () => <Text>page</Text>;
const G = '(tabs)/(overview,devices,wireless,network,more)';
const routes = {
  _layout: () => <Stack />,
  '(tabs)/_layout': () => <Tabs />,
  [`${G}/_layout`]: { default: () => <Stack />, unstable_settings },
  [`${G}/overview/index`]: Page,
  [`${G}/devices/index`]: Page,
  [`${G}/wireless/index`]: Page,
  [`${G}/network/index`]: Page,
  [`${G}/more/index`]: Page,
  [`${G}/network/traffic/index`]: Page,
  [`${G}/network/traffic/[mac]`]: Page,
};

const go = (f: () => void) => act(async () => f());

describe('route config cache (expo-router patch)', () => {
  it('sorts the route configs once per tab, not on every navigation', async () => {
    const r = renderRouter(routes, { initialUrl: '/overview' });
    await r;
    // Warm the cache for the overview tab.
    await go(() => router.push('/network/traffic'));
    await go(() => router.back());
    const sorter = jest.spyOn(forks, 'getRouteConfigSorter');
    for (let i = 0; i < 5; i++) {
      await go(() => router.push('/network/traffic'));
      await go(() => router.back());
    }
    expect(sorter).not.toHaveBeenCalled();
    sorter.mockRestore();
  });

  it('still opens a shared page on the tab it was opened from', async () => {
    const r = renderRouter(routes, { initialUrl: '/overview' });
    await r;
    await go(() => router.push('/network/traffic'));
    expect(r.getSegments()).toEqual(['(tabs)', '(overview)', 'network', 'traffic']);
    await go(() => router.back());
    await go(() => router.navigate(tabHref('devices')));
    await go(() => router.push('/network/traffic/aa'));
    expect(r.getSegments()).toEqual(['(tabs)', '(devices)', 'network', 'traffic', '[mac]']);
    await go(() => router.back());
    await go(() => router.navigate(tabHref('overview')));
    await go(() => router.push('/network/traffic'));
    expect(r.getSegments()).toEqual(['(tabs)', '(overview)', 'network', 'traffic']);
  });
});
