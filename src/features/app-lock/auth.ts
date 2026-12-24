import * as LocalAuthentication from 'expo-local-authentication';

import { useAppLock } from './store';
import type { EnableBlocker } from './policy';

export interface PromptTexts {
  promptMessage: string;
  cancelLabel: string;
}

/** The lock may only be turned on when the device can verify the user with a face or fingerprint. */
export async function enableBlocker(): Promise<EnableBlocker> {
  if (!(await LocalAuthentication.hasHardwareAsync())) return 'no-hardware';
  if (!(await LocalAuthentication.isEnrolledAsync())) return 'not-enrolled';
  return null;
}

/** True while the device has any screen lock (passcode, PIN, pattern or biometrics). */
export async function deviceSecure(): Promise<boolean> {
  try {
    return (await LocalAuthentication.getEnrolledLevelAsync()) !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    // Unknown: assume a lock exists, so the user can retry instead of the lock being dropped.
    return true;
  }
}

/**
 * Face ID / Touch ID / fingerprint, falling back to the device passcode (so a failed or removed biometric
 * never shuts the user out). The system prompt can take the app to the background (Android's passcode
 * screen is another activity); the store ignores app-state changes meanwhile so it does not lock again.
 */
export async function authenticate(texts: PromptTexts): Promise<LocalAuthentication.LocalAuthenticationResult> {
  const store = useAppLock.getState();
  if (store.authenticating) return { success: false, error: 'app_cancel' };
  store.setAuthenticating(true);
  try {
    return await LocalAuthentication.authenticateAsync({
      promptMessage: texts.promptMessage,
      cancelLabel: texts.cancelLabel,
      disableDeviceFallback: false,
    });
  } catch {
    return { success: false, error: 'unknown' };
  } finally {
    useAppLock.getState().setAuthenticating(false);
  }
}
