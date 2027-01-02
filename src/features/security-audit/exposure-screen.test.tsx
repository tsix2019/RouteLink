/**
 * The security checkup's "Open to the internet" section on the demo router: what it lists, the link to the
 * port forward editor, and revoking the UPnP mapping through the confirmation. Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import SecurityCheckup from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/security';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
const mockToast = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/ui/Toast', () => ({ useToast: () => mockToast }));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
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
  mockToast.mockClear();
});

it('lists the ways in and opens the port forward editor', async () => {
  await render(wrap(<SecurityCheckup />));
  await waitFor(() => expect(screen.getByText('Open to the internet')).toBeTruthy());
  // The BitTorrent client's DNAT rule is not in the settings.
  expect(screen.getByText('Not in settings')).toBeTruthy();
  expect(screen.getByText('Another program')).toBeTruthy();
  expect(screen.getByText(/OpenWrt default rule/)).toBeTruthy();
  await waitFor(() => expect(screen.getByText('TCP 8443 → NAS:443')).toBeTruthy());
  await fireEvent.press(screen.getByTestId(/^exposure-forward\|tcp\|8443\|/));
  expect(mockPush).toHaveBeenCalledWith('/network/edit/forward?section=cfg_fwd');
}, 20_000);

it('revokes the UPnP mapping after confirming', async () => {
  await render(wrap(<SecurityCheckup />));
  await waitFor(() => expect(screen.getByTestId(/^exposure-revoke-/)).toBeTruthy());
  // Screen readers hear which mapping each button revokes.
  expect(screen.getByLabelText('Revoke UPnP mapping UDP 3074')).toBeTruthy();
  await fireEvent.press(screen.getByTestId(/^exposure-revoke-/));
  expect(screen.getByText('Revoke UPnP mapping UDP 3074?')).toBeTruthy();
  expect(screen.getByText(/ask for it again/)).toBeTruthy();
  await fireEvent.press(screen.getAllByText('Revoke').at(-1)!);
  await waitFor(() => expect(screen.queryByTestId(/^exposure-revoke-/)).toBeNull(), { timeout: 8_000 });
  expect(mockToast).toHaveBeenCalledWith('UPnP mapping revoked');
}, 20_000);
