/**
 * The Home Assistant screen against the demo router (plugin installed): off at first, a missing broker
 * address is caught, saving writes routelinkd's `config mqtt 'mqtt'` and the status turns connected.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { uci } from '@/api/uci';
import HomeAssistant from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/agent/homeassistant';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockToast = jest.fn();
jest.mock('@/ui/Toast', () => ({ useToast: () => mockToast }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children) };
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
  mockToast.mockClear();
});

it('connects the demo router to Home Assistant', async () => {
  await render(wrap(<HomeAssistant />));
  await waitFor(() => expect(screen.getByText('Off')).toBeTruthy(), { timeout: 20_000 });

  await fireEvent(screen.getByRole('switch'), 'valueChange', true);
  await fireEvent.press(screen.getByTestId('hass-save'));
  expect(await screen.findByText("Enter the broker's IP address or host name")).toBeTruthy();

  await fireEvent.changeText(screen.getByTestId('hass-host'), '192.168.1.10');
  await fireEvent.changeText(screen.getByTestId('hass-username'), 'routelink');
  await fireEvent.changeText(screen.getByTestId('hass-password'), 'secret');
  await fireEvent.press(screen.getByTestId('hass-save'));
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Home Assistant settings saved'), { timeout: 20_000 });

  const stored = (await uci.get(getDemoConnection(), 'routelink')).mqtt;
  expect(stored).toMatchObject({
    enabled: '1',
    host: '192.168.1.10',
    port: '1883',
    username: 'routelink',
    password: 'secret',
    devices: 'marked',
  });
  await waitFor(() => expect(screen.getByText(/^Connected: \d+ devices, \d+ entities$/)).toBeTruthy(), {
    timeout: 20_000,
  });
}, 60_000);
