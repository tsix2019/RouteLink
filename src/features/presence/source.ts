import type { RouterConnection } from '@/api/connection/types';
import { pluginPush } from '@/api/services/agent-rules';
import { parseDeviceMarks } from '@/features/wifi-tools/trust';

import type { PresenceAlert } from './presence';

/**
 * The arrival / leave notices the app's background check has to deliver for one router: none when the
 * plugin pushes them itself (an enabled channel with `device_watch`), the plugin's watched devices when it
 * has no such channel, else the app's own list.
 */
export async function appPresenceAlerts(
  conn: RouterConnection,
  local: Record<string, PresenceAlert> | undefined,
): Promise<Record<string, PresenceAlert>> {
  const plugin = await pluginPush(conn, 'device_watch').catch(() => null);
  if (!plugin?.installed) return local ?? {};
  if (plugin.pushes) return {};
  return Object.fromEntries(
    parseDeviceMarks(plugin.values)
      .filter((m) => m.watch)
      .map((m) => [m.mac, m.presence]),
  );
}
