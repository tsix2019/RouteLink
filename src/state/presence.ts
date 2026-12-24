import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { alertOn, type PresenceAlert } from '@/features/presence/presence';
import { normalizeMac } from '@/utils/mac';

import { kvStorage } from './storage';

/**
 * Arrival / leave notices of routers without the plugin, per router and MAC: the app's background check
 * delivers them. With the plugin they live in the router's UCI instead (features/wifi-tools/trust.ts).
 */
interface PresenceState {
  alerts: Record<string, Record<string, PresenceAlert>>;
  hydrated: boolean;
  setAlert(routerId: string, mac: string, alert: PresenceAlert): void;
}

export const useLocalPresence = create<PresenceState>()(
  persist(
    (set) => ({
      alerts: {},
      hydrated: false,
      setAlert: (routerId, raw, alert) =>
        set((s) => {
          const mac = normalizeMac(raw);
          if (!mac) return s;
          const router = { ...s.alerts[routerId] };
          if (alertOn(alert)) router[mac] = alert;
          else delete router[mac];
          const alerts = { ...s.alerts, [routerId]: router };
          if (!Object.keys(router).length) delete alerts[routerId];
          return { alerts };
        }),
    }),
    {
      name: 'routelink.presence',
      version: 1,
      storage: kvStorage,
      partialize: ({ alerts }) => ({ alerts }),
      onRehydrateStorage: () => () => useLocalPresence.setState({ hydrated: true }),
    },
  ),
);
