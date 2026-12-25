/**
 * The remote-access screen against the demo router (Tailscale logged in, ZeroTier on with two networks).
 * Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import RemoteAccess from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/remote';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
  };
});
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));
// Several round trips to the demo router per test, each re-rendering the whole screen.
jest.setTimeout(20_000);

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
});

describe('remote access', () => {
  it('shows Tailscale and ZeroTier with their peers and networks', async () => {
    await render(wrap(<RemoteAccess />));
    await waitFor(() => expect(screen.getByTestId('remote-tailscale-state')).toHaveTextContent('Connected'));
    expect(screen.getByText('100.101.7.12')).toBeTruthy();
    expect(screen.getByText('Peers (3 of 5 online)')).toBeTruthy();
    expect(screen.getByTestId('remote-peer-vps-tokyo')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('remote-zerotier-state')).toHaveTextContent('Online'));
    expect(screen.getByText('c3f2a9e018')).toBeTruthy();
    expect(screen.getByText('home-lab')).toBeTruthy();
  });

  it('asks before stopping Tailscale, then stops it', async () => {
    await render(wrap(<RemoteAccess />));
    await waitFor(() => expect(screen.getByTestId('remote-tailscale-state')).toHaveTextContent('Connected'));
    const card = within(screen.getByTestId('remote-tailscale'));
    await fireEvent(card.getByLabelText('Tailscale service'), 'valueChange', false);
    expect(screen.getByText('Stop Tailscale?')).toBeTruthy();
    expect(getDemoConnection().state.services.tailscale.running).toBe(true);
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(screen.getByTestId('remote-tailscale-state')).toHaveTextContent('Service stopped'));
    expect(getDemoConnection().state.services.tailscale.enabled).toBe(true);
  });

  it('advertises the LAN without asking', async () => {
    await render(wrap(<RemoteAccess />));
    await waitFor(() => expect(screen.getByTestId('remote-tailscale-lan')).toBeTruthy());
    await fireEvent(within(screen.getByTestId('remote-tailscale-lan')).getByRole('switch'), 'valueChange', true);
    await waitFor(() => expect(getDemoConnection().state.remote.tailscale.routes).toHaveLength(1));
  });

  it('shows the login link when logged out', async () => {
    getDemoConnection().state.remote.tailscale.backend = 'NeedsLogin';
    await render(wrap(<RemoteAccess />));
    await waitFor(() => expect(screen.getByTestId('remote-tailscale-state')).toHaveTextContent('Not logged in'));
    expect(screen.getByTestId('remote-tailscale-url')).toHaveTextContent('https://login.tailscale.com/a/1d2e3f4a5b6c');
  });

  it('validates the network ID, joins, and asks before leaving', async () => {
    await render(wrap(<RemoteAccess />));
    await waitFor(() => expect(screen.getByText('home-lab')).toBeTruthy());
    const input = screen.getByTestId('remote-zerotier-id');
    await fireEvent.changeText(input, 'abc');
    await fireEvent(input, 'blur');
    expect(screen.getByText('A network ID is 16 hexadecimal characters')).toBeTruthy();
    await fireEvent.changeText(input, '1C33C1CED015AB12');
    await fireEvent.press(screen.getByTestId('remote-zerotier-join'));
    await waitFor(() => expect(getDemoConnection().state.remote.zerotier['1c33c1ced015ab12']).toBeTruthy());

    await fireEvent.press(screen.getByTestId('remote-network-a09acf02330ccc61'));
    expect(screen.getByText('Leave office?')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(getDemoConnection().state.remote.zerotier.a09acf02330ccc61).toBeUndefined());
  });

  it('leads to the package screen when a VPN is not installed', async () => {
    const files = jest.requireActual('@/api/connection/demo/remote').REMOTE_FILES as Record<string, number>;
    const saved = { ...files };
    delete files['/usr/sbin/tailscale'];
    try {
      await render(wrap(<RemoteAccess />));
      await waitFor(() => expect(screen.getByTestId('remote-tailscale-missing')).toBeTruthy());
      expect(screen.getByText(/Install the tailscale package/)).toBeTruthy();
      await fireEvent.press(screen.getByTestId('remote-tailscale-missing-install'));
      expect(mockPush).toHaveBeenCalledWith('/more/packages');
    } finally {
      Object.assign(files, saved);
    }
  });
});
