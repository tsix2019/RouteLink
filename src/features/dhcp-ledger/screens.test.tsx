/**
 * The DHCP ledger against the demo router: the LAN interface page links to it, the ledger page shows the pool,
 * the NAS reservation note and the addresses. Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import RouteLinkNative from 'routelink-native';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { getClients } from '@/api/services/clients';
import InterfaceScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface]';
import LedgerScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface]';
import { StaticIpPrompt } from '@/features/devices/StaticIpPrompt';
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

describe('static IP prompt', () => {
  async function setup() {
    const list = await getClients(getDemoConnection());
    const tv = list.find((c) => c.name === 'Living-Room-TV')!;
    const phone = list.find((c) => c.name === 'iPhone-16-Pro')!;
    const onSave = jest.fn();
    await render(wrap(<StaticIpPrompt visible client={tv} clients={list} onCancel={jest.fn()} onSave={onSave} />));
    return { phone, onSave };
  }

  it('saves a free address straight away', async () => {
    const { onSave } = await setup();
    await fireEvent.changeText(screen.getByTestId('prompt-input'), ' 192.168.8.200 ');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('192.168.8.200'));
  });

  it('asks again before reserving an address another device holds', async () => {
    const { phone, onSave } = await setup();
    await fireEvent.changeText(screen.getByTestId('prompt-input'), phone.ipv4!);
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        screen.getByText(`${phone.ipv4} is reserved for “Living-Room-TV”, but “iPhone-16-Pro” holds it with a lease`),
      ).toBeTruthy(),
    );
    expect(onSave).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save Anyway' }));
    expect(onSave).toHaveBeenCalledWith(phone.ipv4);
  });
});
