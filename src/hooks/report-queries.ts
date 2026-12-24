import { getTrafficReport, periodKey, type ReportPeriod } from '@/api/services/traffic-report';

import { AGENT_KEY } from './agent-queries';
import { useRouterQuery } from './router-queries';

/** Under the plugin's key: installing or removing the plugin refreshes the report too. */
export const useTrafficReport = (period: ReportPeriod) =>
  useRouterQuery([AGENT_KEY, 'report', periodKey(period)], (conn) => getTrafficReport(conn, period), {
    staleTime: 60_000,
  });
