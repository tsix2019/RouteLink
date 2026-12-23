import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { kvStorage } from './storage';

/**
 * The overview's network check contacts third-party services, so it is opt-in: `ask` shows the
 * explanation card, `on` runs the checks, `off` hides the card (Settings turns it on again).
 */
export type NetworkCheckMode = 'ask' | 'on' | 'off';

interface NetworkCheckState {
  mode: NetworkCheckMode;
  setMode(mode: NetworkCheckMode): void;
}

export const useNetworkCheckSettings = create<NetworkCheckState>()(
  persist(
    (set) => ({
      mode: 'ask',
      setMode: (mode) => set({ mode }),
    }),
    {
      name: 'routelink.network-check',
      version: 1,
      storage: kvStorage,
      partialize: ({ mode }) => ({ mode }),
    },
  ),
);
