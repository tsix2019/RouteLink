import { getPorts, type EthernetPort } from '@/api/services/ports';
import { RateTracker, type RatePoint } from '@/api/services/traffic';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useSettings } from '@/state/settings';

import { useRouterQuery } from './router-queries';

/** Physical Ethernet ports, polled at the app's refresh interval while the screen is focused. */
export function usePorts() {
  const intervalMs = useSettings((s) => s.refreshIntervalSec) * 1_000;
  return useRouterQuery(['ports'], getPorts, { refetchInterval: intervalMs, staleTime: 0 });
}

/** Rate history per router + port, kept for the app session like the WAN chart's. */
const trackers = new Map<string, RateTracker>();

function trackerFor(key: string): RateTracker {
  let tracker = trackers.get(key);
  if (!tracker) {
    tracker = new RateTracker(60);
    trackers.set(key, tracker);
  }
  return tracker;
}

/** For tests: forget every port's rate history. */
export function resetPortTrackers(): void {
  trackers.clear();
}

/** One port plus its rx/tx rate series, computed from the counters of each poll. */
export function usePortTraffic(id: string | undefined) {
  const intervalMs = useSettings((s) => s.refreshIntervalSec) * 1_000;
  const { router } = useActiveRouter();
  const query = useRouterQuery(
    ['ports', 'traffic', id],
    async (conn): Promise<{ port?: EthernetPort; series: readonly RatePoint[] }> => {
      const port = (await getPorts(conn)).find((p) => p.id === id);
      const tracker = trackerFor(`${router?.id ?? 'none'}:${id ?? ''}`);
      if (port?.counters) tracker.push(Date.now(), port.counters.rxBytes, port.counters.txBytes);
      return { port, series: [...tracker.series] }; // copy: the tracker mutates in place
    },
    { refetchInterval: intervalMs, enabled: !!id, staleTime: 0 },
  );
  const series = query.data?.series ?? [];
  return { ...query, port: query.data?.port, series, latest: series[series.length - 1] };
}
