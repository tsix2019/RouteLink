/**
 * Smoke test of the traffic report screen against the demo router (plugin installed): it loads the month,
 * steps between periods, shares the text, and offers the plugin once no source is left.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Share } from 'react-native';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import Report from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/report';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, headerRight }: { children: ReactNode; headerRight?: ReactNode }) =>
      createElement(View, null, headerRight, children),
    HeaderButton: ({ onPress, accessibilityLabel }: { onPress(): void; accessibilityLabel: string }) =>
      createElement(Text, { onPress }, `header:${accessibilityLabel}`),
  };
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

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
});

it('shows last month from the plugin, shares it and steps to the week', async () => {
  jest.useFakeTimers({ now: new Date(2026, 11, 24, 15, 0), doNotFake: ['nextTick', 'setImmediate'] });
  try {
    mockParams = { period: 'month:2026-11-01' };
    await render(wrap(<Report />));
    expect(screen.getByTestId('report-period').props.children).toBe('November 2026');
    await waitFor(() => expect(screen.getByTestId('report-totals')).toBeTruthy(), { timeout: 30_000 });
    expect(screen.getByText(/^[+−±]\d+% on October 2026$/)).toBeTruthy();
    expect(screen.getByText('Busiest devices')).toBeTruthy();
    expect(screen.getByTestId('report-daily')).toBeTruthy();
    expect(screen.getByText('Online the longest')).toBeTruthy();
    expect(screen.getByText('Data: RouteLink plugin')).toBeTruthy();

    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await fireEvent.press(screen.getByText('header:Share report'));
    expect(share.mock.calls[0][0]).toMatchObject({
      message: expect.stringMatching(/ · traffic in November 2026\n\nTotal /),
    });

    // The current month is the newest.
    await fireEvent.press(screen.getByTestId('report-next'));
    expect(screen.getByTestId('report-period').props.children).toBe('December 2026');
    await fireEvent.press(screen.getByText('segment:Week'));
    expect(screen.getByTestId('report-period').props.children).toBe('Dec 21 – Dec 27');
  } finally {
    jest.useRealTimers();
  }
}, 60_000);

it('offers the plugin when the router has no traffic data at all', async () => {
  getDemoConnection().state.agent.installed = false;
  await render(wrap(<Report />));
  await waitFor(() => expect(screen.getByText('No traffic data')).toBeTruthy(), { timeout: 20_000 });
  await fireEvent.press(screen.getByText('Install the plugin'));
  expect(mockPush).toHaveBeenCalledWith('/more/agent');
}, 30_000);
