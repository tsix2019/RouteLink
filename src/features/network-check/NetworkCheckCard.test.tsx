import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';

import { useLatencyHistory } from '@/hooks/network-check';
import { initI18n } from '@/i18n';
import { useNetworkCheckSettings } from '@/state/network-check';

import { NetworkCheckCard } from './NetworkCheckCard';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));

let mockDemo = true;
jest.mock('@/features/routers/ActiveRouterProvider', () => ({
  useActiveRouter: () => ({ router: { id: 'r1', name: 'Home', isDemo: mockDemo } }),
}));

const wrap = (node: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })}>
    {node}
  </QueryClientProvider>
);

const realFetch = global.fetch;
let fetchMock: jest.Mock;

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  mockDemo = true;
  useNetworkCheckSettings.setState({ mode: 'ask' });
  useLatencyHistory.setState({ byMode: { demo: {}, live: {} } });
  fetchMock = jest.fn(async () => {
    throw new Error('unexpected request');
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
  global.fetch = realFetch;
});

it('asks before contacting anyone, then runs the checks (demo: canned, no requests)', async () => {
  await render(wrap(<NetworkCheckCard />));
  expect(screen.getByText(/contact these third-party services/)).toBeTruthy();
  expect(screen.getByText(/myip\.ipip\.net/)).toBeTruthy();
  expect(screen.queryByText('Public IP')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('network-check-enable'));
  expect(useNetworkCheckSettings.getState().mode).toBe('on');
  await waitFor(() => expect(screen.getAllByText('203.0.113.24').length).toBe(2));
  expect(screen.getAllByText('198.51.100.7').length).toBe(2);
  // Flags next to the countries (CN twice, JP); IPIFY gives no country, so no flag.
  expect(screen.getAllByTestId('ip-flag').map((n) => n.props.children)).toEqual([
    '\u{1F1E8}\u{1F1F3}',
    '\u{1F1E8}\u{1F1F3}',
    '\u{1F1EF}\u{1F1F5}',
  ]);
  expect(screen.getByText(/Split routing active/)).toBeTruthy();
  await waitFor(() => expect(screen.getAllByText(/\d+ ms/).length).toBe(5));
  expect(screen.getByText(/Checked from this phone/)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
  // The IP results, the access list and the note keep a gap between them (GlassCard adds none).
  const body = screen.getByText('Public IP').parent!.parent!;
  expect(StyleSheet.flatten(body.props.style)).toMatchObject({ gap: 16 });
});

it('hides the card when declined', async () => {
  await render(wrap(<NetworkCheckCard />));
  await fireEvent.press(screen.getByTestId('network-check-dismiss'));
  expect(useNetworkCheckSettings.getState().mode).toBe('off');
  expect(screen.queryByTestId('card-network-check')).toBeNull();
});

it('shows a failed source on its own tile only', async () => {
  mockDemo = false;
  useNetworkCheckSettings.setState({ mode: 'on' });
  fetchMock.mockImplementation(async (url: string) => {
    const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (url.includes('ipip')) return json({ ret: 'ok', data: { ip: '203.0.113.5', location: ['中国', '北京'] } });
    if (url.includes('bilibili')) return json({ code: 0, data: { addr: '203.0.113.5', country: '中国' } });
    if (url.includes('ipify')) return json({ ip: '203.0.113.5' });
    if (url.includes('ip.sb')) throw new TypeError('Network request failed');
    return { ok: true, status: 204, json: async () => null };
  });
  await render(wrap(<NetworkCheckCard />));
  await waitFor(() => expect(screen.getByText('Lookup failed')).toBeTruthy());
  expect(screen.getAllByText('203.0.113.5').length).toBe(3);
  expect(screen.getByText(/Same exit/)).toBeTruthy();
  await waitFor(() => expect(screen.getAllByText(/\d+ ms/).length).toBe(5));
  expect(fetchMock.mock.calls.some(([u]) => String(u).includes('generate_204'))).toBe(true);
});
