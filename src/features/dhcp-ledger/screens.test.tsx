/**
 * The DHCP ledger against the demo router: the LAN interface page links to it, the ledger page shows the pool,
 * the NAS reservation note and the addresses. Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import RouteLinkNative from 'routelink-native';

import { resetDemoConnection } from '@/api/connection/manager';
import InterfaceScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface]';
import LedgerScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface]';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
    HeaderButton: () => null,
  };
});

const queryClients: QueryClient[] = [];
function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  queryClients.push(client);
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => {
  initI18n('en');
});

afterEach(() => {
  // Stop the polling so nothing outlives the test.
  queryClients.splice(0).forEach((c) => c.clear());
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
  (RouteLinkNative.getNetworkInfo as jest.Mock).mockResolvedValue({
    isWifi: false,
    ip: null,
    netmask: null,
    gateway: null,
    ifname: null,
  });
});

describe('LAN interface page', () => {
  it('links to the ledger, showing the pool usage', async () => {
    mockParams = { iface: 'lan' };
    await render(wrap(<InterfaceScreen />));
    await waitFor(() => expect(screen.getByTestId('iface-ledger')).toBeTruthy());
    // 12 dynamic leases in a pool of 150.
    expect(screen.getByText('8%')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('iface-ledger'));
    expect(mockPush).toHaveBeenCalledWith('/network/ledger/lan');
  });
});

describe('ledger page', () => {
  it('shows the LAN pool, the NAS note and the known addresses', async () => {
    mockParams = { iface: 'lan' };
    await render(wrap(<LedgerScreen />));
    await waitFor(() => expect(screen.getByTestId('ledger-pool-lan')).toBeTruthy());
    expect(screen.getByText('192.168.8.100 – 192.168.8.249')).toBeTruthy();
    expect(screen.getByText('12 of 150')).toBeTruthy();
    expect(screen.getByText(/reserved for “NAS”, is inside the dynamic range/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('ledger-entry-192.168.8.101'));
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/device\//));
  });

  it('says so for an interface without DHCP', async () => {
    mockParams = { iface: 'wan' };
    await render(wrap(<LedgerScreen />));
    await waitFor(() => expect(screen.getByText('DHCP is not enabled on this interface')).toBeTruthy());
  });
});
