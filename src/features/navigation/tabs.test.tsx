import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Stack, Tabs, router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Pressable, Text } from 'react-native';

import { unstable_settings } from '@/app/(tabs)/(overview,devices,wireless,network,more)/_layout';

import { FRESH_START, focusedTab, homeHref, inTab, isTabRoot, tabHref, tabOfPath, TABS, useOpenPage } from './tabs';

const Page = (name: string) => {
  const P = () => <Text>{name}</Text>;
  P.displayName = name;
  return P;
};

/** A sheet of the root stack with a row opening a tab page, as the device sheet's rows do. */
function Sheet() {
  const open = useOpenPage();
  return (
    <Pressable onPress={() => open('/network/traffic')}>
      <Text>open traffic</Text>
    </Pressable>
  );
}

/** A tab page linking to another tab's page, as the overview's traffic card does. */
function Overview() {
  const open = useOpenPage();
  return (
    <Pressable onPress={() => open('/network/traffic')}>
      <Text>overview</Text>
    </Pressable>
  );
}

// The app's shape: a root stack holding the tabs and the sheets, the tabs sharing one stack of pages.
const G = '(tabs)/(overview,devices,network)';
const routes = {
  _layout: () => <Stack />,
  '(tabs)/_layout': () => <Tabs />,
  [`${G}/_layout`]: { default: () => <Stack />, unstable_settings },
  [`${G}/overview/index`]: Overview,
  [`${G}/devices/index`]: Page('devices'),
  [`${G}/network/index`]: Page('network'),
  [`${G}/network/traffic`]: Page('traffic'),
  sheet: Sheet,
};

const go = (f: () => void) => act(async () => f());

describe('shared tab routes', () => {
  it('opens another tab’s page on the tab on screen, and back returns to where it was opened', async () => {
    const r = renderRouter(routes, { initialUrl: '/overview' });
    await r;
    await fireEvent.press(screen.getByText('overview'));
    expect(r.getSegments()).toEqual(['(tabs)', '(overview)', 'network', 'traffic']);
    await go(() => router.back());
    expect(r.getSegments()).toEqual(['(tabs)', '(overview)', 'overview']);
  });

  it('switches tabs with tabHref, where a bare tab path would push the tab’s list', async () => {
    const r = renderRouter(routes, { initialUrl: '/overview' });
    await r;
    await go(() => router.navigate(tabHref('devices')));
    expect(r.getSegments()).toEqual(['(tabs)', '(devices)', 'devices']);
    expect(isTabRoot(r.getSegments())).toBe(true);
    await go(() => router.navigate(tabHref('overview')));
    await go(() => router.push('/devices'));
    expect(r.getSegments()).toEqual(['(tabs)', '(overview)', 'devices']);
    expect(isTabRoot(r.getSegments())).toBe(false);
  });

  it('closes a sheet and opens the page on the tab under it', async () => {
    const r = renderRouter(routes, { initialUrl: '/overview' });
    await r;
    await go(() => router.navigate(tabHref('devices')));
    await go(() => router.push('/sheet'));
    await fireEvent.press(screen.getByText('open traffic'));
    expect(r.getSegments()).toEqual(['(tabs)', '(devices)', 'network', 'traffic']);
    // No second copy of the tabs above the sheet: the root stack is just the tabs again.
    expect(r.getRouterState()?.routes[0]?.state?.routes.map((x) => x.name)).toEqual(['(tabs)']);
    await go(() => router.back());
    expect(r.getSegments()).toEqual(['(tabs)', '(devices)', 'devices']);
  });

  it('opens a cold link in the page’s own tab with the tab’s root underneath', async () => {
    const r = renderRouter(routes, { initialUrl: String(homeHref('/network/traffic')) });
    await r;
    expect(r.getSegments()).toEqual(['(tabs)', '(network)', 'network', 'traffic']);
    await go(() => router.back());
    expect(r.getSegments()).toEqual(['(tabs)', '(network)', 'network']);
  });
});

describe('tab helpers', () => {
  it('names a path’s tab and builds group paths', () => {
    expect(tabOfPath('/network/traffic?tab=live')).toBe('network');
    expect(tabOfPath('/(devices)/network/traffic')).toBe('network');
    expect(tabOfPath('/wifi-qr')).toBeNull();
    expect(inTab('devices', '/network/traffic')).toBe('/(devices)/network/traffic');
    expect(tabHref('more')).toBe('/(more)/more');
    expect(homeHref('/wireless/scan')).toBe('/(wireless)/wireless/scan');
    expect(homeHref('/(devices)/network')).toBe('/(devices)/network');
    expect(homeHref('/terminal')).toBe('/terminal');
  });

  it('reads the tab on screen from the root stack', () => {
    const state = {
      index: 1,
      routes: [
        {
          name: '(tabs)',
          state: { index: 2, routes: [{ name: '(devices)' }, { name: '(more)' }, { name: '(network)' }] },
        },
        { name: 'device/[mac]' },
      ],
    };
    expect(focusedTab(state)).toBe('network');
    expect(focusedTab({ routes: [{ name: 'welcome' }] })).toBeNull();
  });

  it('keeps the bar under sheets, hides it on pushed pages', () => {
    expect(isTabRoot(['(tabs)', '(more)', 'more'])).toBe(true);
    expect(isTabRoot(['(tabs)', '(more)', 'more', 'about'])).toBe(false);
    expect(isTabRoot(['device', '[mac]'])).toBe(true);
  });

  it('every tab has its own root page and anchor in the app', () => {
    const group = join(__dirname, '../../app/(tabs)/(overview,devices,wireless,network,more)');
    for (const tab of TABS) {
      expect(existsSync(join(group, tab, 'index.tsx'))).toBe(true);
      expect(unstable_settings[tab]).toEqual({ anchor: `${tab}/index` });
    }
    // The state add-router resets to names the overview group and its root page.
    const tabs = FRESH_START.routes[0];
    expect(tabs.name).toBe('(tabs)');
    expect(tabs.state.routes[0].name).toBe('(overview)');
    expect(tabs.state.routes[0].state.routes[0].name).toBe(unstable_settings.overview.anchor);
  });
});
