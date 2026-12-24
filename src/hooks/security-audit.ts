import { getAuditSnapshot } from '@/api/services/security-audit';
import { auditRouter } from '@/features/security-audit/audit';

import { useRouterQuery } from './router-queries';

/** The security checkup, run when the screen opens and on pull-to-refresh. */
export function useSecurityAudit() {
  return useRouterQuery(['security-audit'], async (conn) => auditRouter(await getAuditSnapshot(conn)), {
    staleTime: 0,
  });
}
