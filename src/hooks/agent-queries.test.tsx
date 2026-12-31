import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import { agentWanAddresses } from '@/api/services/agent-diag';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { useSettings } from '@/state/settings';

import { useRefreshTimeline, useWanAddresses, WAN_QUERY_DAYS } from './agent-queries';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('@/api/services/agent-diag', () => ({
  ...jest.requireActual('@/api/services/agent-diag'),
  agentWanAddresses: jest.fn(async () => []),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{children}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true, refreshIntervalSec: 1 });
  client.clear();
  jest.mocked(agentWanAddresses).mockClear();
});

it('asks for the whole history, not just the retention window (the current address is always kept)', async () => {
  const { result } = await renderHook(() => useWanAddresses(true), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const q = jest.mocked(agentWanAddresses).mock.calls[0][1];
  expect(q.end - q.start).toBe(WAN_QUERY_DAYS * 86_400 + 60);
  expect(WAN_QUERY_DAYS * 86_400).toBeLessThanOrEqual(10 * 366 * 86_400);
  expect(WAN_QUERY_DAYS).toBeGreaterThan(365);
});

it('the timeline refresh also reads the WAN addresses again', async () => {
  const { result } = await renderHook(() => ({ wan: useWanAddresses(true), refresh: useRefreshTimeline() }), { wrapper });
  await waitFor(() => expect(result.current.wan.isSuccess).toBe(true));
  expect(agentWanAddresses).toHaveBeenCalledTimes(1);
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(agentWanAddresses).toHaveBeenCalledTimes(2));
});

