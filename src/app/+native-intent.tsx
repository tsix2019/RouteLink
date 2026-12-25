import { homeHref } from '@/features/navigation/tabs';
import { coldStartRoute, widgetRoute } from '@/widgets/links';

/** A link to a page in the tabs, as its path: "routelink://network/traffic" → "/network/traffic". */
const TAB_LINK = /^(?:routelink:\/\/|\/)((?:overview|devices|wireless|network|more)(?:[/?#].*)?)$/;

/**
 * Links from the home-screen widgets (design §19). Opened cold, Expo Router would show a sheet (Wi-Fi QR)
 * or a full-screen page (terminal, assistant) with nothing underneath to go back to: those open over the
 * overview instead. A link to a page in the tabs opens in that page's own tab (the tabs share their routes,
 * src/features/navigation/tabs.ts): "/devices" switches to the Devices tab rather than pushing the list
 * onto the tab on screen. Any other link keeps Expo Router's own handling.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  try {
    const route = initial ? widgetRoute(path) : null;
    const cold = route && coldStartRoute(route);
    if (cold) return String(homeHref(cold));
    const tabLink = TAB_LINK.exec(path);
    return tabLink ? String(homeHref(`/${tabLink[1]}`)) : path;
  } catch {
    return path;
  }
}
