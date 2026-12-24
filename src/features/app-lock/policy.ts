import type { LocalAuthenticationResult } from 'expo-local-authentication';

/** Minutes away from the app before it locks again; 0 locks on every return. */
export type AppLockDelay = 0 | 1 | 5;
export const APP_LOCK_DELAYS: AppLockDelay[] = [0, 1, 5];
/** i18n key under applock:settings.delays. */
export const APP_LOCK_DELAY_KEY = { 0: 'immediately', 1: 'one', 5: 'five' } as const satisfies Record<AppLockDelay, string>;

/** Whether coming back after `backgroundAt` (ms) needs an unlock. */
export function shouldLockOnReturn(backgroundAt: number | null, now: number, delayMin: AppLockDelay): boolean {
  if (backgroundAt === null) return false;
  // A clock that went backwards (time zone or manual change) must not skip the lock.
  const away = now - backgroundAt;
  return delayMin === 0 || away < 0 || away >= delayMin * 60_000;
}

/**
 * What an authentication attempt means for the lock screen:
 * - `unlocked`: let the user in.
 * - `retry`: cancelled or failed; stay locked and offer to try again.
 * - `lockout`: too many attempts; the system's own wait applies (the passcode still works).
 * - `no-security`: the device has no screen lock any more, so nothing can verify the user. The lock is
 *   turned off rather than locking them out of their own app.
 */
export type UnlockOutcome = 'unlocked' | 'retry' | 'lockout' | 'no-security';

export function unlockOutcome(result: LocalAuthenticationResult, deviceSecure: boolean): UnlockOutcome {
  if (result.success) return 'unlocked';
  switch (result.error) {
    case 'not_enrolled':
    case 'passcode_not_set':
    case 'not_available':
      return deviceSecure ? 'retry' : 'no-security';
    case 'lockout':
      return 'lockout';
    default:
      return 'retry';
  }
}

/** Why the lock cannot be turned on, or null when it can. */
export type EnableBlocker = 'no-hardware' | 'not-enrolled' | null;
