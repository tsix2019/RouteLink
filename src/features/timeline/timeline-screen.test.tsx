/**
 * The timeline page against the demo router: a day of rows, the printer's evening dropouts merged into one
 * row that opens in place, and the group filter.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import Timeline from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockParams: { mac?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    HeaderButton: () => null,
  };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

const MERGED = 'Online / Offline ×6';

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  delete mockParams.mac;
});

it("shows yesterday with the printer's dropouts merged, opens the row and filters by group", async () => {
  await render(wrap(<Timeline />));
  await waitFor(() => expect(screen.getByTestId('timeline-earlier')).toBeTruthy(), { timeout: 30_000 });
  expect(screen.getByText('Today')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('timeline-earlier'));
  expect(screen.getByText('Yesterday')).toBeTruthy();
  await screen.findByText(MERGED, {}, { timeout: 30_000 });
  // The row is titled with the device's name once the device list has loaded (the MAC until then).
  await waitFor(() => expect(screen.getAllByText('HP-LaserJet').length).toBeGreaterThan(0));

  // Opening the merged row lists its six events under it.
  const before = screen.queryAllByText('Offline').length;
  await fireEvent.press(screen.getByText(MERGED));
  expect(screen.queryAllByText('Offline')).toHaveLength(before + 3);
  expect(screen.queryAllByText('Online').length).toBeGreaterThanOrEqual(3);

  // Internet only: the printer's row goes away.
  await fireEvent.press(screen.getByTestId('timeline-group'));
  await fireEvent.press(screen.getByTestId('select-wan'));
  await waitFor(() => expect(screen.queryByText(MERGED)).toBeNull());
});

it('opens filtered to the device named in the link', async () => {
  const printer = getDemoConnection().state.devices.find((d) => d.hostname === 'HP-LaserJet')!;
  mockParams.mac = encodeURIComponent(printer.mac);
  await render(wrap(<Timeline />));
  await waitFor(() => expect(screen.getByTestId('timeline-earlier')).toBeTruthy(), { timeout: 30_000 });
  await fireEvent.press(screen.getByTestId('timeline-earlier'));
  await screen.findByText(MERGED, {}, { timeout: 30_000 });
  // Every row is the printer's, so rows are titled with what happened: the name shows only once, as the
  // value of the device filter row (the device sheet is closed and renders nothing).
  await waitFor(() => expect(screen.queryAllByText('HP-LaserJet')).toHaveLength(1));
});
