/**
 * Smoke tests of the roaming screens against the demo network group (gateway + demo AP): they load, show
 * both APs and align an SSID's fast-roaming settings through a safe apply on the router that differs.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import RouteLinkNative from 'routelink-native';

import { DEMO_AP_ID, DEMO_AP_NAME } from '@/api/connection/demo/connection';
import { getDemoApConnection, resetDemoConnection } from '@/api/connection/manager';
import { getRoamingStatus } from '@/api/services/roaming';
import RoamingSsid from '@/app/(tabs)/(overview,devices,wireless,network,more)/wireless/roaming/[ssid]';
import Roaming from '@/app/(tabs)/(overview,devices,wireless,network,more)/wireless/roaming/index';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: mockBack }),
  useNavigation: () => ({ dispatch: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
    HeaderButton: () => null,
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
  mockBack.mockClear();
  mockParams = {};
  (RouteLinkNative.getNetworkInfo as jest.Mock).mockResolvedValue({
    isWifi: false,
    ip: null,
    netmask: null,
    gateway: null,
    ifname: null,
  });
});

describe('roaming overview', () => {
  it('shows both APs, their devices, suggestions, mesh and usteer', async () => {
    await render(wrap(<Roaming />));
    await waitFor(() => expect(screen.getByTestId('roaming-ssid-RouteLink-5G')).toBeTruthy());
    expect(screen.getByTestId(`roaming-ap-${DEMO_AP_ID}/radio1`)).toBeTruthy();
    expect(screen.getByTestId('roaming-tip-same-channel')).toBeTruthy();
    expect(screen.getByTestId('roaming-tip-roaming-mismatch-RouteLink-5G')).toBeTruthy();
    expect(screen.getByTestId(`roaming-mesh-${DEMO_AP_ID}-mesh_radio1`)).toBeTruthy();
    expect(screen.getByTestId(`roaming-steering-${DEMO_AP_ID}-usteer`)).toBeTruthy();
    expect(screen.getByText(`Devices on ${DEMO_AP_NAME}`)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/^-\d+ dBm$/).length).toBeGreaterThan(0));

    await fireEvent.press(screen.getByTestId('roaming-ssid-RouteLink-5G'));
    expect(mockPush).toHaveBeenCalledWith('/wireless/roaming/RouteLink-5G');
  });
});

describe('roaming settings of one SSID', () => {
  it('aligns the mobility domain on the AP that differs', async () => {
    mockParams = { ssid: 'RouteLink-5G' };
    await render(wrap(<RoamingSsid />));
    await waitFor(() => expect(screen.getByTestId('roaming-issue-md-mismatch')).toBeTruthy());
    expect(String(screen.getByTestId('roaming-md').props.value)).toBe('a1b2');

    await fireEvent.press(screen.getByTestId('roaming-recommended'));
    await fireEvent.press(screen.getByTestId('roaming-apply'));
    expect(screen.getByText('Change roaming settings?')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(
      async () => {
        const net = (await getRoamingStatus(getDemoApConnection())).networks.find((n) => n.ssid === 'RouteLink-5G');
        expect(net).toMatchObject({ ft: true, mobilityDomain: 'a1b2', rrm: true, btm: true });
      },
      { timeout: 8_000 },
    );
    await waitFor(() => expect(mockBack).toHaveBeenCalled(), { timeout: 5_000 });
  }, 20_000);

  it('rejects an invalid mobility domain', async () => {
    mockParams = { ssid: 'RouteLink-5G' };
    await render(wrap(<RoamingSsid />));
    await waitFor(() => expect(screen.getByTestId('roaming-md')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('roaming-md'), 'zz');
    await fireEvent.press(screen.getByTestId('roaming-apply'));
    expect(screen.getByText('Use 4 hex digits, e.g. a1b2.')).toBeTruthy();
  });
});
