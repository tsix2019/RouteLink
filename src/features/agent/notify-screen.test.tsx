/**
 * The push channel screen on the demo router: "unusual traffic" is offered by a plugin 1.2.0 build, off for a
 * new channel while the other events are on, and not offered by an older build.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import ChannelScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/agent/notify/[section]';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

/** Capabilities the plugin reports instead of the demo's own (an older build); undefined: the demo's. */
let mockCapabilities: string[] | undefined;

jest.mock('@/hooks/agent-queries', () => {
  const actual = jest.requireActual('@/hooks/agent-queries');
  return {
    ...actual,
    useAgentStatus: () => {
      const status = actual.useAgentStatus();
      if (!mockCapabilities || status.data?.state !== 'ok') return status;
      return { ...status, data: { ...status.data, info: { ...status.data.info, capabilities: mockCapabilities } } };
    },
  };
});
jest.mock('@/ui/Toast', () => ({ useToast: () => jest.fn() }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ section: 'new' }),
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children) };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

const ANOMALY = 'Unusual traffic (spikes, heavy upload, many connections)';
const OUTAGE = 'Internet outages and recovery';

/** A toggle's state: iOS renders a Switch (value), Android the capsule (accessibilityState.checked). */
const isOn = (label: string) => {
  const el = screen.getByRole('switch', { name: label });
  return (el.props.value ?? el.props.accessibilityState?.checked) as boolean;
};

beforeAll(() => initI18n('en'));
beforeEach(() => {
  mockCapabilities = undefined;
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
});

it('offers unusual traffic, off for a new channel', async () => {
  await render(wrap(<ChannelScreen />));
  expect(await screen.findByText(ANOMALY, {}, { timeout: 20_000 })).toBeTruthy();
  expect(isOn(ANOMALY)).toBe(false);
  expect(isOn(OUTAGE)).toBe(true);
}, 60_000);

it('does not offer it where the plugin cannot detect it', async () => {
  mockCapabilities = ['traffic', 'limits', 'quotas', 'notify'];
  await render(wrap(<ChannelScreen />));
  expect(await screen.findByText(OUTAGE, {}, { timeout: 20_000 })).toBeTruthy();
  expect(screen.queryByText(ANOMALY)).toBeNull();
}, 60_000);
