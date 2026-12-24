import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { usePluginModule, useRules } from '@/features/control/hooks';
import { useTrust } from '@/features/wifi-tools/useTrust';
import { useLocalPresence } from '@/state/presence';
import { normalizeMac } from '@/utils/mac';

import { NO_ALERT, type PresenceAlert } from './presence';

/**
 * Who delivers a device's arrival / leave notices:
 * - `router`: the plugin, through its push channels (also while the app is closed);
 * - `no-channel`: the plugin keeps the setting, but none of its channels sends `device_watch` yet;
 * - `app`: no plugin (or one without push messages): the app's background check, which can be late.
 */
export type PresenceMode = 'router' | 'no-channel' | 'app';

export function usePresenceAlert(rawMac: string) {
  const mac = normalizeMac(rawMac) ?? rawMac;
  const { router } = useActiveRouter();
  const routerId = router?.id ?? 'none';
  const trust = useTrust();
  const notify = usePluginModule('notify');
  const onRouter = trust.source === 'plugin' && notify.supported;
  const rules = useRules(onRouter);
  const local = useLocalPresence((s) => s.alerts[routerId]?.[mac]);
  const setLocal = useLocalPresence((s) => s.setAlert);

  const channels = (rules.data?.channels ?? []).filter((c) => c.enabled && c.events.includes('device_watch'));
  const mode: PresenceMode = onRouter ? (channels.length || !rules.data ? 'router' : 'no-channel') : 'app';
  const value: PresenceAlert = (onRouter ? trust.presence.get(mac) : local) ?? NO_ALERT;

  return {
    mode,
    value,
    /** Names of the router's channels that send these notices. */
    channels: channels.map((c) => c.name || c.type),
    ready: trust.ready && !notify.loading,
    busy: trust.busy,
    /** The app's background check reads the router with its saved password. */
    canRunInBackground: router?.isDemo || !!router?.profile?.savePassword,
    set: (next: PresenceAlert): Promise<unknown> =>
      onRouter ? trust.setPresence(mac, next) : Promise.resolve(setLocal(routerId, mac, next)),
  };
}
