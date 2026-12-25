/**
 * The ports screens against the demo router (an OpenWrt One: 2.5G WAN, 1G LAN), plus the label helpers.
 * Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import type { EthernetPort } from '@/api/services/ports';
import PortDetail from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/ports/[name]';
import Ports from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/ports/index';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { resetPortTrackers } from '@/hooks/port-queries';
import { i18n, initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

import { linkSummary, portLabel, shortSpeed } from './labels';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top, title }: { children: ReactNode; top?: ReactNode; title?: string }) =>
      createElement(View, null, createElement(Text, null, `title:${title}`), top, children),
  };
});

const clients: QueryClient[] = [];
function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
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
  clients.splice(0).forEach((c) => c.clear());
});

beforeEach(() => {
  resetDemoConnection();
  resetPortTrackers();
  useSettings.setState({ demoMode: true, refreshIntervalSec: 1 });
  mockPush.mockClear();
  mockParams = {};
});

describe('labels', () => {
  const t = i18n.t.bind(i18n) as Parameters<typeof portLabel>[0];
  const port = (p: Partial<EthernetPort>): EthernetPort => ({
    id: 'lan1',
    device: 'lan1',
    role: { kind: 'lan', index: 1 },
    carrier: true,
    up: true,
    interfaces: [],
    ...p,
  });

  it('shortens speeds for the tiles', () => {
    expect([10, 100, 1000, 2500, 10000].map(shortSpeed)).toEqual(['10M', '100M', '1G', '2.5G', '10G']);
  });

  it('names ports by role', () => {
    expect(portLabel(t, port({}))).toBe('LAN 1');
    expect(portLabel(t, port({ role: { kind: 'lan' } }))).toBe('LAN');
    expect(portLabel(t, port({ role: { kind: 'wan' } }))).toBe('WAN');
    expect(portLabel(t, port({ role: { kind: 'other' }, device: 'eth3' }))).toBe('eth3');
    expect(
      portLabel(t, port({ role: { kind: 'other' }, device: undefined, switchPort: { switch: 'switch0', port: 4 } })),
    ).toBe('Port 4');
  });

  it('summarises the link', () => {
    expect(linkSummary(t, port({ speedMbps: 100, duplex: 'half' }))).toBe('100 Mbps · Half duplex');
    expect(linkSummary(t, port({ speedMbps: 2500 }))).toBe('2.5 Gbps');
    expect(linkSummary(t, port({}))).toBe('Connected');
    expect(linkSummary(t, port({ carrier: false }))).toBe('No cable');
    expect(linkSummary(t, port({ up: false }))).toBe('Disabled');
  });
});

describe('ports screen', () => {
  it('shows the strip and the list, WAN first, and opens a port', async () => {
    await render(wrap(<Ports />));
    await waitFor(() => expect(screen.getByTestId('port-tile-eth0')).toBeTruthy());
    expect(screen.getByLabelText('WAN: 2.5 Gbps · Full duplex')).toBeTruthy();
    expect(screen.getByLabelText('LAN: 1 Gbps · Full duplex')).toBeTruthy();
    expect(screen.getByText('2.5G')).toBeTruthy();
    expect(screen.getByText('1G')).toBeTruthy();
    expect(screen.getByText('eth0 · 2.5 Gbps · Full duplex')).toBeTruthy();
    expect(screen.getByText('eth1 · 1 Gbps · Full duplex')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('port-tile-eth1'));
    expect(mockPush).toHaveBeenCalledWith('/network/ports/eth1');
    await fireEvent.press(screen.getByTestId('port-eth0'));
    expect(mockPush).toHaveBeenLastCalledWith('/network/ports/eth0');
  });
});

describe('port detail', () => {
  it('shows link, membership and counters, and charts the throughput', async () => {
    mockParams = { name: 'eth1' };
    await render(wrap(<PortDetail />));
    await waitFor(() => expect(screen.getByTestId('port-counters')).toBeTruthy());
    expect(screen.getByText('title:LAN')).toBeTruthy();
    expect(screen.getByText('Auto-negotiation')).toBeTruthy();
    expect(screen.getByText('On')).toBeTruthy();
    expect(screen.getByText('br-lan')).toBeTruthy();
    expect(screen.getByText('LAN', { exact: true })).toBeTruthy();
    expect(screen.getByText('Dropped In')).toBeTruthy();
    expect(screen.getByText('Collecting samples…')).toBeTruthy();
    // The second and third polls give the first rates.
    await waitFor(() => expect(screen.queryByText('Collecting samples…')).toBeNull(), { timeout: 5_000 });
    expect(screen.getAllByText(/\d (K|M|G)?bps$/).length).toBeGreaterThanOrEqual(2);
  }, 10_000);

  it('says when the port is gone', async () => {
    mockParams = { name: 'lan9' };
    await render(wrap(<PortDetail />));
    await waitFor(() => expect(screen.getByText('The router no longer reports this port')).toBeTruthy());
  });
});
