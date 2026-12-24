/**
 * The traffic ranking against the demo router: another sort re-orders the rows on screen at once (no
 * skeleton in between), in the order the router then confirms.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import * as agent from '@/api/services/agent';
import Traffic from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    HeaderButton: () => null,
  };
});
jest.mock('@/ui/Segmented', () => {
  const { createElement } = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Segmented: ({ values, onChange }: { values: string[]; onChange(e: object): void }) =>
      createElement(
        View,
        null,
        values.map((v, i) =>
          createElement(
            Text,
            { key: v, onPress: () => onChange({ nativeEvent: { selectedSegmentIndex: i } }) },
            `segment:${v}`,
          ),
        ),
      ),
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

/** MACs of the ranking rows, top to bottom. */
const ranking = () =>
  screen
    .queryAllByTestId(/^traffic-([0-9a-f]{2}:){5}[0-9a-f]{2}$/i)
    .map((row) => String(row.props.testID).slice('traffic-'.length));

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
});

it('re-sorts the rows in place when the sort changes', async () => {
  const summary = jest.spyOn(agent, 'agentSummary');
  await render(wrap(<Traffic />));
  await waitFor(() => expect(ranking().length).toBeGreaterThan(2), { timeout: 30_000 });
  const byTotal = ranking();

  await fireEvent.press(screen.getByText('segment:Upload'));
  // Straight away, from the rows already loaded: still a list, not a skeleton, already in the new order.
  const immediate = ranking();
  expect(immediate).toHaveLength(byTotal.length);

  // The router's answer for the new sort has the same order.
  await waitFor(() =>
    expect(summary).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ sort: 'tx' })),
  );
  const answer = await summary.mock.results.at(-1)!.value;
  expect(immediate).toEqual(answer.devices.map((d: { mac: string }) => d.mac));
  await waitFor(() => expect(ranking()).toEqual(immediate));
  summary.mockRestore();
}, 60_000);
