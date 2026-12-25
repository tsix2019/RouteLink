/**
 * Smoke test of the security checkup screen on the demo router: it scores the router and fixes UPnP
 * through the confirmation, then shows the new score. Navigation chrome is stubbed.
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

it('fixes UPnP on the demo router after confirming, and shows the new score', async () => {
  await render(wrap(<SecurityCheckup />));
  await waitFor(() => expect(screen.getByTestId('security-score')).toBeTruthy());
  expect(screen.getByText('90')).toBeTruthy();
  // Port forwards are only listed: no fix button.
  expect(screen.queryByTestId('security-fix-port-forward')).toBeNull();

  await fireEvent.press(screen.getByTestId('security-fix-upnp'));
  expect(screen.getByText('Fix this issue?')).toBeTruthy();
  expect(screen.getByText(/^Turn off UPnP/)).toBeTruthy();
  expect(screen.getByText(/undoes these changes/)).toBeTruthy();
  await fireEvent.press(screen.getAllByText('Fix').at(-1)!);

  await waitFor(() => expect(screen.getByText('100')).toBeTruthy(), { timeout: 8_000 });
  expect(screen.queryByTestId('security-upnp')).toBeNull();
  expect(mockToast).toHaveBeenCalledWith('Fixed. Score 90 → 100');
}, 20_000);
