import { act, renderHook, waitFor } from '@testing-library/react-native';

import type { AgentInfo } from '@/api/services/agent';
import { collectReach } from '@/api/services/reach';

import { useReach, type ReachTarget } from './useReach';

jest.mock('@/api/services/reach', () => ({
  ...jest.requireActual('@/api/services/reach'),
  collectReach: jest.fn(),
}));
const mockActive = { connection: { id: 'conn' } };
jest.mock('@/features/routers/ActiveRouterProvider', () => ({ useActiveRouter: () => mockActive }));
let mockStatus: { data?: unknown; isError: boolean } = { isError: false };
jest.mock('@/hooks/agent-queries', () => ({ useAgentStatus: () => mockStatus }));
const mockCaps = { data: undefined, isError: true };
jest.mock('@/hooks/router-queries', () => ({ useCapabilities: () => mockCaps }));

const collect = collectReach as jest.MockedFunction<typeof collectReach>;

/** What the plugin status refetch changes every time (storage, commits, live lease) and what it does not. */
const info = (o: Partial<AgentInfo> = {}) =>
  ({
    modules: ['traffic', 'dns'],
    capabilities: ['dns'],
    dnsEnabled: true,
    storage: { usedBytes: 1000, limitBytes: 10_000 },
    lastCommit: 1_800_000_000,
    liveUntil: 0,
    ...o,
  }) as AgentInfo;
const ok = (o: Partial<AgentInfo> = {}) => ({ data: { state: 'ok', info: info(o) }, isError: false });

beforeEach(() => {
  collect.mockReset();
  collect.mockRejectedValue(new Error('stopped here'));
});

it('does not restart the check when only the plugin’s counters change', async () => {
  const target: ReachTarget = { mac: '02:00:00:00:00:01', host: 'www.example.com' };
  mockStatus = ok();
  const { result, rerender } = await renderHook(() => useReach(target));
  await waitFor(() => expect(result.current.running).toBe(false));
  expect(collect).toHaveBeenCalledTimes(1);
  expect(collect.mock.calls[0][1].agent).toEqual({
    modules: ['traffic', 'dns'],
    capabilities: ['dns'],
    dnsEnabled: true,
  });

  for (let i = 1; i <= 3; i++) {
    mockStatus = ok({
      storage: { usedBytes: 1000 + i, limitBytes: 10_000 },
      lastCommit: 1_800_000_000 + i,
      liveUntil: i,
    });
    await act(async () => {
      rerender({});
      await Promise.resolve();
    });
  }
  expect(collect).toHaveBeenCalledTimes(1);
  expect(result.current.running).toBe(false);

  // What the check reads did change: check again.
  mockStatus = ok({ dnsEnabled: false });
  await act(async () => {
    rerender({});
    await Promise.resolve();
  });
  await waitFor(() => expect(collect).toHaveBeenCalledTimes(2));
});
