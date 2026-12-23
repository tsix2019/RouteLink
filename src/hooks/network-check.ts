import { useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { create } from 'zustand';

import type { LatencyResult, Site } from '@/features/network-check/checks';
import { demoLatency, demoPublicIps } from '@/features/network-check/demo';
import { checkPublicIps, measureSites } from '@/features/network-check/run';

/** Re-run while the overview is on screen. */
export const NETWORK_CHECK_INTERVAL_MS = 60_000;
/** Latency samples kept per site for the sparklines (memory only). */
export const LATENCY_HISTORY = 10;

type History = Partial<Record<Site['id'], number[]>>;

interface LatencyHistoryState {
  /** Demo and live samples are kept apart so switching modes does not mix them. */
  byMode: { demo: History; live: History };
  push(demo: boolean, results: readonly LatencyResult[]): void;
}

export const useLatencyHistory = create<LatencyHistoryState>()((set) => ({
  byMode: { demo: {}, live: {} },
  push: (demo, results) =>
    set((s) => {
      const key = demo ? 'demo' : 'live';
      const next: History = { ...s.byMode[key] };
      for (const r of results) {
        // Failures show as a bad badge; leaving them out keeps the sparkline's scale readable.
        if (r.ms == null) continue;
        next[r.id] = [...(next[r.id] ?? []), r.ms].slice(-LATENCY_HISTORY);
      }
      return { byMode: { ...s.byMode, [key]: next } };
    }),
}));

/**
 * The overview's network check, run from this phone (not the router): public IPs and site latency.
 * Runs when the screen gains focus (if the last run is older than the interval) and then every
 * minute while focused. Demo mode returns canned results without touching the network.
 */
export function useNetworkCheck({ enabled, demo }: { enabled: boolean; demo: boolean }) {
  const focused = useIsFocused();
  const active = enabled && focused;
  const common = {
    enabled: active,
    staleTime: NETWORK_CHECK_INTERVAL_MS - 5_000,
    refetchInterval: active ? NETWORK_CHECK_INTERVAL_MS : (false as const),
    retry: false,
  };
  const ips = useQuery({
    queryKey: ['network-check', 'ip', demo],
    queryFn: () => (demo ? Promise.resolve(demoPublicIps()) : checkPublicIps()),
    ...common,
  });
  const latency = useQuery({
    queryKey: ['network-check', 'latency', demo],
    queryFn: async () => {
      const results = demo ? demoLatency() : await measureSites();
      useLatencyHistory.getState().push(demo, results);
      return results;
    },
    ...common,
  });
  const history = useLatencyHistory((s) => s.byMode[demo ? 'demo' : 'live']);
  return {
    ips,
    latency,
    history,
    refresh: () => Promise.all([ips.refetch(), latency.refetch()]),
  };
}
