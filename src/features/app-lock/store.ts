import type { AppStateStatus } from 'react-native';
import { create } from 'zustand';

import { shouldLockOnReturn, type AppLockDelay } from './policy';

/** Run-time lock state (not persisted: a cold start locks whenever the setting is on). */
interface AppLockState {
  locked: boolean;
  /** Locked since launch: the app's screens have not been shown yet. */
  coldStart: boolean;
  /** When the app last went to the background (ms), null while in front. */
  backgroundAt: number | null;
  /** A system prompt is up: app-state changes it causes are not the user leaving. */
  authenticating: boolean;
  lock(): void;
  /** At launch, once the settings are loaded. */
  lockAtLaunch(): void;
  unlock(): void;
  setAuthenticating(on: boolean): void;
}

export const useAppLock = create<AppLockState>()((set) => ({
  locked: false,
  coldStart: false,
  backgroundAt: null,
  authenticating: false,
  lock: () => set({ locked: true }),
  lockAtLaunch: () => set({ locked: true, coldStart: true }),
  unlock: () => set({ locked: false, coldStart: false, backgroundAt: null }),
  setAuthenticating: (authenticating) => set({ authenticating }),
}));

/**
 * Feeds an app-state change into the lock. "inactive" (iOS: app switcher, Control Center, the Face ID
 * prompt itself) is not leaving; the app-switcher snapshot is covered natively instead.
 */
export function onAppStateChange(
  state: AppStateStatus,
  settings: { enabled: boolean; delayMin: AppLockDelay },
  now: number = Date.now(),
) {
  const s = useAppLock.getState();
  if (!settings.enabled || s.authenticating) return;
  if (state === 'background') {
    if (s.backgroundAt === null) useAppLock.setState({ backgroundAt: now });
    // Locked before the snapshot is taken: nothing shows when the user comes back.
    if (settings.delayMin === 0) s.lock();
  } else if (state === 'active') {
    if (!s.locked && shouldLockOnReturn(s.backgroundAt, now, settings.delayMin)) s.lock();
    if (!useAppLock.getState().locked) useAppLock.setState({ backgroundAt: null });
  }
}
