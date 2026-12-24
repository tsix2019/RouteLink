import { usePathname, useRouter } from 'expo-router';
import * as ScreenCapture from 'expo-screen-capture';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { useSettings } from '@/state/settings';

import { onAppStateChange, useAppLock } from './store';

export const APP_LOCK_ROUTE = '/app-lock';
const CAPTURE_KEY = 'app-lock';

/**
 * Hides the app's content outside the app while the lock is on: iOS blurs the app-switcher snapshot
 * (and inactive states such as Control Center); Android sets FLAG_SECURE, which blanks the Recents
 * thumbnail (and, as a side effect, blocks screenshots).
 */
async function protectContent(on: boolean) {
  if (Platform.OS === 'ios') {
    await (on ? ScreenCapture.enableAppSwitcherProtectionAsync(1) : ScreenCapture.disableAppSwitcherProtectionAsync());
  } else if (Platform.OS === 'android') {
    await (on ? ScreenCapture.preventScreenCaptureAsync(CAPTURE_KEY) : ScreenCapture.allowScreenCaptureAsync(CAPTURE_KEY));
  }
}

/**
 * Drives the app lock from the root layout. A cold start with the lock on renders only the lock screen
 * (`inline`) until the user is verified, so no screen mounts behind it and a launch link still opens
 * afterwards. Later locks (back from the background) push the full-screen `app-lock` route, which also
 * covers sheets and modals that iOS presents above the root view; `cover` hides the screens until it is up.
 */
export function useAppLockGate(): { inline: boolean; cover: boolean } {
  // The root layout renders this once the settings are loaded: their value now decides the cold start
  // (before the store is read below, so the first render already sees the lock).
  useState(() => {
    if (useSettings.getState().appLock) useAppLock.getState().lockAtLaunch();
  });
  const enabled = useSettings((s) => s.appLock);
  const delayMin = useSettings((s) => s.appLockDelayMin);
  const locked = useAppLock((s) => s.locked);
  const booting = useAppLock((s) => s.coldStart);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      onAppStateChange(state, { enabled, delayMin });
      // FLAG_SECURE belongs to the window; set it again in case the activity was recreated.
      if (state === 'active' && enabled) void protectContent(true).catch(() => undefined);
    });
    return () => sub.remove();
  }, [enabled, delayMin]);

  useEffect(() => {
    void protectContent(enabled).catch(() => undefined);
  }, [enabled]);

  useEffect(() => {
    if (booting) return;
    if (locked && pathname !== APP_LOCK_ROUTE) router.push(APP_LOCK_ROUTE);
    else if (!locked && pathname === APP_LOCK_ROUTE) {
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }
  }, [booting, locked, pathname, router]);

  // Until the route is up (a lock decided on return, after a delay), a plain cover hides the screens.
  return { inline: booting, cover: !booting && locked && pathname !== APP_LOCK_ROUTE };
}
