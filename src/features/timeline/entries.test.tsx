/** The timeline's two entry points against the demo router: the overview card and the device section. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import * as timelineService from '@/api/services/timeline';
import { useRecentTimeline } from '@/hooks/agent-queries';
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

it('reads the last week at fetch time, so a refetch sees the clock move (not frozen by the compiler)', async () => {
  const spy = jest.spyOn(timelineService, 'getTimeline');
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  try {
    const { result } = await renderHook(() => useRecentTimeline({ max: 10 }), { wrapper: ({ children }) => wrap(children) });
    await waitFor(() => expect(result.current.data).toBeDefined(), { timeout: 30_000 });
    const first = spy.mock.calls.at(-1)![1];
    expect(first.end).toBe(1_800_000_060);
    now.mockReturnValue(1_800_000_000_000 + 3_600_000);
    await result.current.refetch();
    const second = spy.mock.calls.at(-1)![1];
    expect(second.end).toBe(1_800_003_660);
    expect(second.end - second.start).toBe(7 * 86_400);
  } finally {
    now.mockRestore();
    spy.mockRestore();
  }
});

it('a failed read hides the device section and says so on the card', async () => {
  const spy = jest.spyOn(timelineService, 'getTimeline').mockRejectedValue(new Error('boom'));
  try {
    await render(wrap(<RecentActivityCard />));
    expect(await screen.findByText("Couldn't load recent activity", {}, { timeout: 30_000 })).toBeTruthy();
    await render(wrap(<DeviceTimelineSection mac="AA:BB:CC:00:00:01" />));
    // The section is mounted (and loading) once its read for this device has started...
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mac: 'AA:BB:CC:00:00:01' })),
    );
    // ...and disappears once the rejected read has settled into the error state.
    await waitFor(() => {
      expect(screen.queryByTestId('device-timeline')).toBeNull();
      expect(screen.queryByText('Loading…')).toBeNull();
    });
  } finally {
    spy.mockRestore();
  }
});
