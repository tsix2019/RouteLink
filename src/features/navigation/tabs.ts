import { useNavigation, useRouter, type Href } from 'expo-router';
import { useCallback } from 'react';

/**
 * The tabs share one route group, `(tabs)/(overview,devices,wireless,network,more)`: every page exists in
 * every tab's stack, and its URL has no group in it (`/network/traffic`).
 *
 * - From a page in a tab, push a path as usual: it opens on the tab the user is in, so back returns there.
 * - To switch tabs, use tabHref(tab): a bare '/devices' would push the device list onto the current tab.
 * - From a sheet or full-screen page of the root stack, use useOpenPage(): pushing from there would stack a
 *   second copy of the tabs above the sheet.
 * - Links from outside (notifications, widgets, the demo link) name the page's own tab: homeHref(path).
 */
export const TABS = ['overview', 'devices', 'wireless', 'network', 'more'] as const;
export type TabName = (typeof TABS)[number];

const isTab = (s: string | undefined): s is TabName => !!s && (TABS as readonly string[]).includes(s);

/** The tab a path belongs to by its first segment: '/network/traffic?tab=live' → 'network'. */
export function tabOfPath(path: string): TabName | null {
  const first = path.replace(/^\/(\([^)]*\)\/)*/, '').split(/[/?#]/)[0];
  return isTab(first) ? first : null;
}

/** A path opened in the given tab's stack: inTab('devices', '/network/traffic') → '/(devices)/network/traffic'. */
export function inTab(tab: TabName, path: string): Href {
  return `/(${tab})${path.startsWith('/') ? path : `/${path}`}` as Href;
}

/** A tab's root page; navigating to it switches to that tab. */
export function tabHref(tab: TabName, query = ''): Href {
  return inTab(tab, `/${tab}${query}`);
}

/** A path opened in the tab it belongs to (paths outside the tabs stay as they are). */
export function homeHref(path: string): Href {
  if (/^\/\(/.test(path)) return path as Href;
  const tab = tabOfPath(path);
  return tab ? inTab(tab, path) : (path as Href);
}

interface StateLike {
  index?: number;
  routes?: { name: string; state?: StateLike }[];
}

/** The tab on screen, from a navigation state that holds the tabs (the root stack's). */
export function focusedTab(state: StateLike | undefined): TabName | null {
  const tabs = state?.routes?.find((r) => r.name === '(tabs)')?.state;
  const name = tabs?.routes?.[tabs.index ?? 0]?.name.replace(/^\((.*)\)$/, '$1');
  return isTab(name) ? name : null;
}

/**
 * Opens a tab page from a screen of the root stack (a sheet, a full-screen page): closes it and pushes the
 * page onto the tab underneath, so back returns to where the sheet was opened. From a page in a tab it
 * just pushes.
 */
export function useOpenPage() {
  const nav = useRouter();
  const navigation = useNavigation();
  return useCallback(
    (path: string) => {
      const state = navigation.getState() as StateLike | undefined;
      const rootScreen = !!state?.routes?.some((r) => r.name === '(tabs)');
      if (!rootScreen) {
        nav.push(path as Href);
        return;
      }
      const tab = focusedTab(state) ?? tabOfPath(path) ?? 'overview';
      if (nav.canGoBack()) nav.back();
      nav.push(inTab(tab, path));
    },
    [nav, navigation],
  );
}

/**
 * Whether the segments are a tab's own root page: ['(tabs)', '(devices)', 'devices'] is, while
 * ['(tabs)', '(overview)', 'devices'] is the device list pushed onto the overview tab.
 */
export function isTabRoot(segments: readonly string[]): boolean {
  const [root, group, page, ...rest] = segments.filter((s) => s !== 'index');
  // A sheet over the tabs keeps the bar as it was (the stack under it is not in the segments).
  if (root !== '(tabs)' || !group || !page) return true;
  return rest.length === 0 && group === `(${page})`;
}

/** A root-stack state of just the overview tab on its root page: for reset() after adding a router. */
export const FRESH_START = {
  index: 0,
  routes: [
    {
      name: '(tabs)',
      state: { index: 0, routes: [{ name: '(overview)', state: { index: 0, routes: [{ name: 'overview/index' }] } }] },
    },
  ],
};
