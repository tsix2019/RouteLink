import { demoResourceHistory } from '@/api/connection/demo/resources';
import { readResources, ResourceTracker, type ResourcePoint } from '@/api/services/resources';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useSettings } from '@/state/settings';

import { useRouterQuery } from './router-queries';

export const RESOURCE_CAPACITY = 60;

/** One history at a time: switching routers starts the new one's history from scratch. */
let current: { key: string; tracker: ResourceTracker } | undefined;

function trackerFor(key: string, intervalMs: number): ResourceTracker {
  if (current?.key !== key) {
    // Polls pause while the overview is hidden; a pause of a few intervals starts the chart over.
    current = { key, tracker: new ResourceTracker(RESOURCE_CAPACITY, intervalMs * 3 + 2_000) };
  }
  return current.tracker;
}

/** Test hook: forget the history. */
export function resetResourceHistory(): void {
  current = undefined;
}

export interface ResourceHistory {
  series: readonly ResourcePoint[];
  latest?: ResourcePoint;
  /** null until the first poll; false when the router does not let the app read /proc/stat. */
  cpuAvailable: boolean | null;
}

/**
 * CPU / memory / load history for the active router, one point per poll while the screen is focused. Each
 * poll feeds `system info` (and /proc/stat while it is readable) into the router's tracker.
 */
export function useResources() {
  const intervalMs = useSettings((s) => s.refreshIntervalSec) * 1_000;
  const { router } = useActiveRouter();
  const key = `${router?.id ?? 'none'}:${intervalMs}`;
  const query = useRouterQuery(
    ['resources', intervalMs],
    async (conn): Promise<ResourceHistory> => {
      const tracker = trackerFor(key, intervalMs);
      if (conn.kind === 'demo') {
        tracker.seed(demoResourceHistory(RESOURCE_CAPACITY - 1, intervalMs, Date.now()));
      }
      const reading = await readResources(conn, tracker.cpuAvailable !== false);
      tracker.push(Date.now(), reading);
      const series = [...tracker.series]; // copy: the tracker mutates in place
      return { series, latest: series[series.length - 1], cpuAvailable: tracker.cpuAvailable };
    },
    { refetchInterval: intervalMs, staleTime: 0 },
  );
  return {
    series: query.data?.series ?? [],
    latest: query.data?.latest,
    cpuAvailable: query.data?.cpuAvailable ?? null,
    isLoading: query.isLoading,
    error: query.error,
  };
}
