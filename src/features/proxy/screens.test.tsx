/**
 * The proxy plugin screens against the demo router (OpenClash running, SSR Plus off, Passwall running).
 * Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import ProxyPluginScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/proxy/[plugin]';
import ProxyPlugins from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/proxy/index';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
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
  mockParams = {};
});

describe('proxy plugin list', () => {
  it('shows a card per detected plugin and opens its page', async () => {
    await render(wrap(<ProxyPlugins />));
    await waitFor(() => expect(screen.getByTestId('proxy-openclash-state')).toHaveTextContent('Running'));
    expect(screen.getByTestId('proxy-ssrplus-state')).toHaveTextContent('Off');
    expect(screen.getByTestId('proxy-passwall-state')).toHaveTextContent('Running');
    expect(screen.getByText('Demo-Airport.yaml')).toBeTruthy();
    expect(screen.getByText('JP-Osaka')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('proxy-openclash-open'));
    expect(mockPush).toHaveBeenCalledWith('/network/proxy/openclash');
  });

  it('asks before turning a plugin off, then stops it', async () => {
    await render(wrap(<ProxyPlugins />));
    await waitFor(() => expect(screen.getByTestId('proxy-passwall-state')).toHaveTextContent('Running'));
    const card = within(screen.getByTestId('proxy-passwall'));
    await fireEvent(card.getByLabelText('Passwall'), 'valueChange', false);
    expect(screen.getByText('Turn off Passwall?')).toBeTruthy();
    expect(getDemoConnection().state.services.passwall.running).toBe(true);
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(screen.getByTestId('proxy-passwall-state')).toHaveTextContent('Off'));
    expect(getDemoConnection().state.services.passwall.running).toBe(false);
  });

  it('switches SSR Plus on without asking', async () => {
    await render(wrap(<ProxyPlugins />));
    await waitFor(() => expect(screen.getByTestId('proxy-ssrplus-state')).toHaveTextContent('Off'));
    await fireEvent(within(screen.getByTestId('proxy-ssrplus')).getByLabelText('SSR Plus+'), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('proxy-ssrplus-state')).toHaveTextContent('Running'));
    expect(screen.getByText('HK-Demo-01')).toBeTruthy();
  });
});

describe('OpenClash page', () => {
  beforeEach(() => {
    mockParams = { plugin: 'openclash' };
  });

  it('picks a node per group, tests latency, switches mode and shows the log', async () => {
    await render(wrap(<ProxyPluginScreen />));
    await waitFor(() => expect(screen.getByTestId('proxy-node-Proxy/HK 02')).toBeTruthy());
    expect(screen.getAllByText('Selector group')).toHaveLength(3);
    expect(screen.getByText('URLTest group')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('proxy-node-Proxy/HK 02'));
    await waitFor(() => expect(getDemoConnection().state.proxy.clash.selected.Proxy).toBe('HK 02'));

    await fireEvent.press(screen.getByTestId('proxy-test-Auto'));
    await waitFor(() => expect(screen.getAllByText('Timeout').length).toBeGreaterThan(0));

    await fireEvent.press(screen.getByTestId('proxy-mode'));
    await fireEvent.press(screen.getByTestId('select-global'));
    await waitFor(() => expect(getDemoConnection().state.uci.openclash.config.proxy_mode).toBe('global'));
    await waitFor(() => expect(screen.getByText('GLOBAL')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('proxy-log-toggle'));
    await waitFor(() => expect(screen.getByTestId('proxy-log')).toHaveTextContent(/OpenClash Start Successful!/));
  });

  it('restarts only after confirming', async () => {
    await render(wrap(<ProxyPluginScreen />));
    await waitFor(() => expect(screen.getByTestId('proxy-openclash-restart')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('proxy-openclash-restart'));
    expect(screen.getByText('Restart OpenClash?')).toBeTruthy();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.queryByText('Restart OpenClash?')).toBeNull();
    expect(getDemoConnection().state.proxy.logs.openclash.some((l) => l.endsWith('openclash started'))).toBe(false);
    await fireEvent.press(screen.getByTestId('proxy-openclash-restart'));
    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(getDemoConnection().state.proxy.logs.openclash.some((l) => l.endsWith('openclash started'))).toBe(true),
    );
  });
});

describe('SSR Plus page', () => {
  it('hides server addresses until asked', async () => {
    mockParams = { plugin: 'ssrplus' };
    await render(wrap(<ProxyPluginScreen />));
    await waitFor(() => expect(screen.getByTestId('proxy-node-main/cfg_srv1')).toBeTruthy());
    expect(screen.queryByText(/hk1\.example\.net/)).toBeNull();
    await fireEvent(screen.getByLabelText('Show server addresses'), 'valueChange', true);
    expect(screen.getByText('ss · hk1.example.net:8388')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('proxy-node-main/cfg_srv2'));
    await waitFor(() => expect(getDemoConnection().state.uci.shadowsocksr.cfg_global.global_server).toBe('cfg_srv2'));
  });
});
