import { useQueries } from '@tanstack/react-query';

import { getRoamingStatus } from '@/api/services/roaming';
import { useGroupRouters } from '@/features/wifi-tools/useGroupWifi';

import type { RouterRoaming } from './consistency';

export const ROAMING_KEY = 'roaming';

export interface RouterRoamingQuery extends RouterRoaming {
  needsPassword: boolean;
  error: unknown;
  isLoading: boolean;
}

/** Roaming, mesh and steering status of every router of the active group. */
export function useGroupRoaming(): { routers: RouterRoamingQuery[]; refetch: () => void } {
  const routers = useGroupRouters();
  const results = useQueries({
    queries: routers.map((r) => ({
      queryKey: [r.id, ROAMING_KEY],
      queryFn: () => getRoamingStatus(r.connection!),
      enabled: !!r.connection,
      staleTime: 15_000,
    })),
  });
  return {
    routers: routers.map((r, i) => ({
      routerId: r.id,
      name: r.name,
      status: results[i].data,
      needsPassword: !r.connection,
      error: results[i].error,
      isLoading: results[i].isLoading,
    })),
    refetch: () => results.forEach((q) => void q.refetch()),
  };
}
