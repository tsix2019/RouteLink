import { revokeUpnp, type UpnpLease } from '@/api/services/exposure';
import { applyAuditRepair, getAuditSnapshot, type AuditRepair } from '@/api/services/security-audit';
import { hasPublicKey } from '@/api/services/ssh-keys';
import { auditRouter } from '@/features/security-audit/audit';
import { storedAppPublicKey } from '@/features/terminal/appKey';

import { useRouterMutation, useRouterQuery } from './router-queries';

/**
 * The security checkup, run when the screen opens and on pull-to-refresh, with what its fixes need: the
 * snapshot and whether the app's SSH key is on the router (only looked up when SSH password login is a finding).
 */
export function useSecurityAudit() {
  return useRouterQuery(
    ['security-audit'],
    async (conn) => {
      const snapshot = await getAuditSnapshot(conn);
      const result = auditRouter(snapshot);
      let appKeyInstalled: boolean | null = null;
      if (result.findings.some((f) => f.id === 'ssh-password')) {
        const line = await storedAppPublicKey().catch(() => null);
        appKeyInstalled = line ? await hasPublicKey(conn, line).catch(() => null) : false;
      }
      return { ...result, snapshot, appKeyInstalled };
    },
    { staleTime: 0 },
  );
}

/** Applies checkup fixes; the screens showing what they changed refresh afterwards. */
export function useAuditRepair() {
  return useRouterMutation(
    (conn, repair: AuditRepair) => applyAuditRepair(conn, repair),
    [['security-audit'], ['firewall'], ['radios'], ['system-time'], ['services'], ['ssh-key']],
  );
}

/** Revokes one UPnP mapping; the checkup reads everything again afterwards. */
export function useRevokeUpnp() {
  return useRouterMutation((conn, lease: UpnpLease) => revokeUpnp(conn, lease), [['security-audit']]);
}
