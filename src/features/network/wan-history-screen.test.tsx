/**
 * The WAN address history page and its row on the interface page, against the demo router (plugin
 * installed, gateway). Navigation chrome is stubbed like in the diagnostics screen tests.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import InterfaceScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface]';
import WanHistory from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/wan-history';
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

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
});

it('lists the demo changes newest first with their reasons', async () => {
  await render(wrap(<WanHistory />));
  await waitFor(() => expect(screen.getByText('203.0.113.45')).toBeTruthy());
  expect(screen.getAllByText('203.0.113.88')).toHaveLength(2);
  expect(screen.getByText('After a reconnect · 2001:db8:45::/56')).toBeTruthy();
  expect(screen.getByText('Changed while connected · 2001:db8:45::/56')).toBeTruthy();
  expect(screen.getByText('Recording started · 2001:db8:23::/56')).toBeTruthy();
});

it('links the WAN interface page to the history', async () => {
  mockParams = { iface: 'wan' };
  await render(wrap(<InterfaceScreen />));
  await waitFor(() => expect(screen.getByTestId('iface-wan-history')).toBeTruthy());
  await fireEvent.press(screen.getByText('Address history'));
  expect(mockPush).toHaveBeenCalledWith('/network/wan-history');
});

it('does not offer it on the LAN page', async () => {
  mockParams = { iface: 'lan' };
  await render(wrap(<InterfaceScreen />));
  await waitFor(() => expect(screen.getByText('Addresses')).toBeTruthy());
  expect(screen.queryByTestId('iface-wan-history')).toBeNull();
});
