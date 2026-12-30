/** The timeline's two entry points against the demo router: the overview card and the device section. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

import { DeviceTimelineSection } from './DeviceTimelineSection';
import { RecentActivityCard } from './RecentActivityCard';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: jest.fn(), canGoBack: () => false }),
  useNavigation: () => ({ getState: () => undefined }),
  useIsFocused: () => true,
}));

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
});

it('the overview card shows at most five recent rows and opens the timeline', async () => {
  await render(wrap(<RecentActivityCard />));
  await waitFor(() => expect(screen.queryAllByTestId(/^timeline-compact-/).length).toBeGreaterThan(0), {
    timeout: 30_000,
  });
  expect(screen.queryAllByTestId(/^timeline-compact-/).length).toBeLessThanOrEqual(5);
  await fireEvent.press(screen.getByTestId('card-timeline'));
  expect(mockPush).toHaveBeenCalledWith('/more/timeline');
});

it("the device section lists the device's latest rows and opens its timeline", async () => {
  const printer = getDemoConnection().state.devices.find((d) => d.hostname === 'HP-LaserJet')!;
  await render(wrap(<DeviceTimelineSection mac={printer.mac} />));
  // One merged row per evening; the section keeps the latest three.
  const merged = await screen.findAllByText('Online / Offline ×6', {}, { timeout: 30_000 });
  expect(merged.length).toBeGreaterThanOrEqual(1);
  expect(screen.queryAllByTestId(/^timeline-row-/).length).toBeLessThanOrEqual(3);
  await fireEvent.press(screen.getByTestId('device-timeline'));
  expect(mockPush).toHaveBeenCalledWith(`/more/timeline?mac=${encodeURIComponent(printer.mac)}`);
});
