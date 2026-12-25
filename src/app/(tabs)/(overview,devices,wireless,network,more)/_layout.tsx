import { AppStack } from '@/features/navigation/AppStack';

export { RouteErrorBoundary as ErrorBoundary } from '@/ui/RouteErrorBoundary';

/**
 * Shared routes: every tab's stack holds every page, so a page opened from another tab's screen (the
 * overview's traffic card, a device's speed limit) is pushed onto the tab the user is in and back
 * returns to where they came from. Each group's anchor is its own root page: links that name a group
 * (src/features/navigation/tabs.ts) and cold deep links still get it underneath for the back button.
 */
export const unstable_settings = {
  anchor: 'overview/index',
  overview: { anchor: 'overview/index' },
  devices: { anchor: 'devices/index' },
  wireless: { anchor: 'wireless/index' },
  network: { anchor: 'network/index' },
  more: { anchor: 'more/index' },
};

export default function Layout() {
  return <AppStack />;
}
