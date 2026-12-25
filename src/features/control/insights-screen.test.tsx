/**
 * The destinations and DNS pages against the demo router (plugin installed, DNS logging on): app badges in
 * the rankings, the traffic share by app, and the activity, timeline and ranking charts of the lookups.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import Destinations from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/destinations';
import Dns from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/dns';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children) };
});
jest.mock('@/ui/Segmented', () => {
  const { createElement } = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Segmented: ({ values, onChange }: { values: string[]; onChange(e: object): void }) =>
      createElement(
        View,
        null,
        values.map((v, i) =>
          createElement(
            Text,
            { key: v, onPress: () => onChange({ nativeEvent: { selectedSegmentIndex: i } }) },
            `segment:${v}`,
          ),
        ),
      ),
  };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

/** The demo's living-room TV (a video device: Bilibili, TikTok, YouTube, Netflix, iQIYI). */
const TV = '02:5E:00:00:00:0A';

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  jest.useFakeTimers({ now: new Date(2026, 11, 24, 21, 0), doNotFake: ['nextTick', 'setImmediate'] });
});
afterEach(() => jest.useRealTimers());

async function tvMac() {
  const { getDemoConnection } =
    jest.requireActual<typeof import('@/api/connection/manager')>('@/api/connection/manager');
  const { getAgentDevices } = jest.requireActual<typeof import('@/api/services/agent')>('@/api/services/agent');
  const devices = await getAgentDevices(getDemoConnection());
  return devices.find((d) => d.hostname === 'Living-Room-TV')?.mac ?? TV;
}

it('ranks a device’s destinations by app with badges and a share chart', async () => {
  mockParams = { mac: await tvMac() };
  await render(wrap(<Destinations />));
  await waitFor(() => expect(screen.getByTestId('dest-share')).toBeTruthy(), { timeout: 30_000 });
  const share = within(screen.getByTestId('dest-share'));
  expect(share.getByTestId('dest-donut')).toBeTruthy();
  expect(share.getByText('Bilibili')).toBeTruthy();
  expect(screen.getAllByTestId('service-bilibili', { includeHiddenElements: true }).length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('service-netflix', { includeHiddenElements: true }).length).toBeGreaterThan(0);

  // By domain: the host names come back, each with its badge.
  await fireEvent.press(screen.getByText('segment:By Domain'));
  expect(screen.getByText('upos-sz-mirrorcos.bilivideo.com')).toBeTruthy();
  expect(screen.getByText('v16-webapp.tiktok.com')).toBeTruthy();
});

it('charts when the lookups happened, per app and per device', async () => {
  mockParams = {};
  await render(wrap(<Dns />));
  await waitFor(() => expect(screen.getByTestId('dns-activity')).toBeTruthy(), { timeout: 30_000 });
  expect(screen.getByText('Lookup Timeline')).toBeTruthy();
  const ranking = within(screen.getByTestId('dns-ranking'));
  expect(ranking.getAllByText(/^\d+ lookups · \d+%$/).length).toBeGreaterThan(3);
  // The list rows carry the badges too.
  await waitFor(() =>
    expect(screen.getAllByTestId('service-wechat', { includeHiddenElements: true }).length).toBeGreaterThan(0),
  );

  // Selecting an app in the ranking narrows the activity chart to it.
  const first = ranking.getAllByRole('button')[0];
  const label = String(first.props.accessibilityLabel).split(',')[0];
  await fireEvent.press(first);
  expect(within(screen.getByTestId('dns-activity')).getByText(new RegExp(`^${label} · \\d+ lookups$`))).toBeTruthy();

  await fireEvent.press(screen.getByText('segment:By Device'));
  const devices = within(screen.getByTestId('dns-ranking'))
    .getAllByRole('button')
    .map((b) => String(b.props.accessibilityLabel).split(',')[0]);
  expect(devices).toContain('iPhone-16-Pro');
  expect(devices).not.toContain('WeChat');
});
