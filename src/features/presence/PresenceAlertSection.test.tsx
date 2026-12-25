/** The device sheet's arrival / leave switches against the demo router, with and without its plugin. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { DEMO_ROUTER_ID } from '@/api/connection/demo/connection';
import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useLocalPresence } from '@/state/presence';
import { useSettings } from '@/state/settings';

import { PresenceAlertSection } from './PresenceAlertSection';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useNavigation: () => ({ getState: () => undefined }),
  useIsFocused: () => true,
}));
jest.mock('@/features/background/task', () => ({ allowNotifications: jest.fn(async () => true) }));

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

const macOf = (host: string) => getDemoConnection().state.devices.find((d) => d.hostname === host)!.mac;
const deviceSection = (mac: string) =>
  Object.values(getDemoConnection().state.uci.routelink).find((s) => s['.type'] === 'device' && s.mac === mac);

beforeAll(() => initI18n('en'));

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  useLocalPresence.setState({ alerts: {} });
});

it('shows what the router pushes for a watched device and saves changes to its UCI', async () => {
  const mac = macOf('iPhone-16-Pro');
  await render(wrap(<PresenceAlertSection mac={mac} name="iPhone" />));
  await waitFor(() => expect(screen.getByTestId('presence-leave-after')).toHaveTextContent(/10 min/));
  // The demo's Bark channel is called "iPhone".
  expect(screen.getByText(/pushes these itself through iPhone/)).toBeTruthy();

  await fireEvent(screen.getByLabelText('When It Comes Home'), 'valueChange', false);
  await waitFor(() => expect(deviceSection(mac)).toMatchObject({ watch: '1', arrive: '0', leave: '1' }));

  await fireEvent.press(screen.getByTestId('presence-leave-after'));
  await fireEvent.press(screen.getByText('30 min'));
  await waitFor(() => expect(deviceSection(mac)).toMatchObject({ leave_after: '1800' }));

  await fireEvent(screen.getByLabelText('When It Leaves'), 'valueChange', false);
  await waitFor(() => expect(deviceSection(mac)).toMatchObject({ watch: '0', trusted: '1' }));
  // The UI follows once the refetched config arrives, which can lag the write under load.
  await waitFor(() => expect(screen.queryByTestId('presence-leave-after')).toBeNull());
});

it('asks for a push channel when the router has none for these notices', async () => {
  getDemoConnection().state.uci.routelink.cfg_notify_bark.enabled = '0';
  await render(wrap(<PresenceAlertSection mac={macOf('NAS')} name="NAS" />));
  await waitFor(() => expect(screen.getByTestId('presence-setup')).toBeTruthy());
  expect(screen.getByLabelText('When It Comes Home').props.accessibilityState?.checked ?? false).toBeFalsy();
});

it('keeps the notices in the app, with their delay explained, without the plugin', async () => {
  getDemoConnection().state.agent.installed = false;
  const mac = macOf('Galaxy-S25');
  await render(wrap(<PresenceAlertSection mac={mac} name="Galaxy" />));
  await waitFor(() => expect(screen.getByText(/checks in the background/)).toBeTruthy());

  await fireEvent(screen.getByLabelText('When It Comes Home'), 'valueChange', true);
  await waitFor(() =>
    expect(useLocalPresence.getState().alerts[DEMO_ROUTER_ID]).toEqual({
      [mac]: { arrive: true, leave: false, leaveAfter: 10 },
    }),
  );
  expect(deviceSection(mac)).toBeUndefined();
});
