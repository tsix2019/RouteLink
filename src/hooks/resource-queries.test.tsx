import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { FixtureConnection } from '../../test/fixture-connection';
import type { RouterConnection } from '@/api/connection/types';
import { DemoConnection } from '@/api/connection/demo/connection';
import { useSettings } from '@/state/settings';

import { resetResourceHistory, useResources } from './resource-queries';

jest.mock('expo-router', () => ({ useIsFocused: () => true }));

let mockRouter = { id: 'a' };
let mockConnection: RouterConnection;
jest.mock('@/features/routers/ActiveRouterProvider', () => ({
  useActiveRouter: () => ({ router: mockRouter }),
  useMemberConnection: () => mockConnection,
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  resetResourceHistory();
  useSettings.setState({ refreshIntervalSec: 1 });
  mockRouter = { id: 'a' };
});

it('accumulates one point per poll and falls back to load when /proc/stat is denied', async () => {
  mockConnection = new FixtureConnection();
  const { result } = await renderHook(() => useResources(), { wrapper });
  await waitFor(() => expect(result.current.series.length).toBeGreaterThanOrEqual(3), { timeout: 5_000 });
  expect(result.current.cpuAvailable).toBe(false);
  expect(result.current.latest?.cpu).toBeNull();
  expect(result.current.latest?.memTotal).toBe(8187625472);
});

it('starts the history over when the router changes', async () => {
  mockConnection = new FixtureConnection();
  const { result, rerender } = await renderHook(() => useResources(), { wrapper });
  await waitFor(() => expect(result.current.series.length).toBeGreaterThanOrEqual(2), { timeout: 4_000 });
  mockRouter = { id: 'b' };
  mockConnection = new FixtureConnection();
  await rerender({});
  await waitFor(() => expect(result.current.series.length).toBe(1), { timeout: 4_000 });
});

it('seeds the demo router with a minute of CPU history', async () => {
  mockRouter = { id: 'demo' };
  mockConnection = new DemoConnection(2026, Date.now, 0);
  const { result } = await renderHook(() => useResources(), { wrapper });
  await waitFor(() => expect(result.current.cpuAvailable).toBe(true));
  expect(result.current.series.length).toBeGreaterThanOrEqual(59);
  expect(result.current.series.length).toBeLessThanOrEqual(60);
  expect(result.current.latest?.cpu).toBeGreaterThan(0);
});
