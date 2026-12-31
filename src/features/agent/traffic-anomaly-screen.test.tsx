/**
 * A device's traffic page on the demo router: the unusual-traffic section needs the plugin's `anomaly`
 * capability, and an older plugin never gets the new event type names (it would refuse the whole query).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { getAgentDevices } from '@/api/services/agent';
import DeviceTraffic from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/[mac]';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

/** Capabilities the plugin reports instead of the demo's own (an older build); undefined: the demo's. */
let mockCapabilities: string[] | undefined;
let mockMac = '';
/** The `types` of every events query the page made. */
let mockEventTypes: (string[] | undefined)[] = [];

jest.mock('@/hooks/agent-queries', () => {
  const actual = jest.requireActual('@/hooks/agent-queries');
  return {
    ...actual,
    useAgentStatus: () => {
      const status = actual.useAgentStatus();
      if (!mockCapabilities || status.data?.state !== 'ok') return status;
      return { ...status, data: { ...status.data, info: { ...status.data.info, capabilities: mockCapabilities } } };
    },
    useAgentEvents: (q: { types?: string[] } | null) => {
      if (q) mockEventTypes.push(q.types);
      return actual.useAgentEvents(q);
    },
  };
});
jest.mock('@/ui/transition', () => ({ ...jest.requireActual('@/ui/transition'), useTransitionDone: () => true }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ mac: mockMac, range: 'last7d' }),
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

const NEW_TYPES = ['traffic_spike', 'upload_high', 'conns_high'];

beforeAll(() => initI18n('en'));
beforeEach(async () => {
  mockCapabilities = undefined;
  mockEventTypes = [];
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockMac = (await getAgentDevices(getDemoConnection())).find((d) => d.hostname === 'Desk-PC')!.mac;
});

it('shows the demo spike where the plugin detects anomalies', async () => {
  await render(wrap(<DeviceTraffic />));
  expect(await screen.findByText('Unusual traffic', {}, { timeout: 20_000 })).toBeTruthy();
  expect(screen.getByText('Traffic spike · Severe')).toBeTruthy();
  expect(mockEventTypes.some((t) => t?.some((x) => NEW_TYPES.includes(x)))).toBe(true);
}, 60_000);

it('neither asks for nor shows anomalies on an older plugin', async () => {
  mockCapabilities = ['traffic', 'limits', 'quotas', 'notify'];
  await render(wrap(<DeviceTraffic />));
  // the presence list is there: the page has loaded
  expect(await screen.findByText('Online and offline', {}, { timeout: 20_000 })).toBeTruthy();
  expect(screen.queryByText('Unusual traffic')).toBeNull();
  expect(mockEventTypes.length).toBeGreaterThan(0);
  expect(mockEventTypes.flat().filter((x) => NEW_TYPES.includes(x ?? ''))).toEqual([]);
}, 60_000);
