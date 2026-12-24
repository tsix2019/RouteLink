import * as LocalAuthentication from 'expo-local-authentication';

import { authenticate, deviceSecure, enableBlocker } from './auth';
import { onAppStateChange, useAppLock } from './store';

const on = (delayMin: 0 | 1 | 5) => ({ enabled: true, delayMin });
const texts = { promptMessage: 'Unlock', cancelLabel: 'Cancel' };

beforeEach(() => {
  useAppLock.setState({ locked: false, coldStart: false, backgroundAt: null, authenticating: false });
  jest.clearAllMocks();
});

describe('onAppStateChange', () => {
  it('"immediately" locks as soon as the app leaves, before the snapshot', () => {
    onAppStateChange('background', on(0), 1000);
    expect(useAppLock.getState()).toMatchObject({ locked: true, backgroundAt: 1000 });
  });

  it('inactive (app switcher, Face ID prompt) is not leaving', () => {
    onAppStateChange('inactive', on(0), 1000);
    onAppStateChange('active', on(0), 2000);
    expect(useAppLock.getState().locked).toBe(false);
  });

  it('a delay locks only after that long away', () => {
    onAppStateChange('background', on(1), 0);
    expect(useAppLock.getState().locked).toBe(false);
    onAppStateChange('active', on(1), 30_000);
    expect(useAppLock.getState()).toMatchObject({ locked: false, backgroundAt: null });

    onAppStateChange('background', on(1), 100_000);
    onAppStateChange('active', on(1), 160_000);
    expect(useAppLock.getState().locked).toBe(true);
  });

  it('keeps the first time away when background repeats', () => {
    onAppStateChange('background', on(5), 0);
    onAppStateChange('background', on(5), 200_000);
    onAppStateChange('active', on(5), 300_000);
    expect(useAppLock.getState().locked).toBe(true);
  });

  it('does nothing while off', () => {
    onAppStateChange('background', { enabled: false, delayMin: 0 }, 0);
    onAppStateChange('active', { enabled: false, delayMin: 0 }, 10 * 60_000);
    expect(useAppLock.getState()).toMatchObject({ locked: false, backgroundAt: null });
  });

  it('ignores the trip to the background a system prompt causes (Android passcode screen)', () => {
    useAppLock.setState({ authenticating: true });
    onAppStateChange('background', on(0), 0);
    useAppLock.setState({ authenticating: false });
    onAppStateChange('active', on(0), 5000);
    expect(useAppLock.getState().locked).toBe(false);
  });

  it('unlock forgets the time away', () => {
    onAppStateChange('background', on(0), 0);
    useAppLock.getState().unlock();
    expect(useAppLock.getState()).toMatchObject({ locked: false, backgroundAt: null });
  });
});

describe('auth', () => {
  it('enableBlocker: needs a sensor with a face or finger enrolled', async () => {
    expect(await enableBlocker()).toBeNull();
    jest.mocked(LocalAuthentication.isEnrolledAsync).mockResolvedValueOnce(false);
    expect(await enableBlocker()).toBe('not-enrolled');
    jest.mocked(LocalAuthentication.hasHardwareAsync).mockResolvedValueOnce(false);
    expect(await enableBlocker()).toBe('no-hardware');
  });

  it('deviceSecure: any screen lock counts; an error assumes one', async () => {
    expect(await deviceSecure()).toBe(true);
    jest.mocked(LocalAuthentication.getEnrolledLevelAsync).mockResolvedValueOnce(LocalAuthentication.SecurityLevel.NONE);
    expect(await deviceSecure()).toBe(false);
    jest.mocked(LocalAuthentication.getEnrolledLevelAsync).mockRejectedValueOnce(new Error('x'));
    expect(await deviceSecure()).toBe(true);
  });

  it('authenticate: allows the passcode fallback and flags the prompt while it is up', async () => {
    let during = false;
    jest.mocked(LocalAuthentication.authenticateAsync).mockImplementationOnce(async () => {
      during = useAppLock.getState().authenticating;
      return { success: true };
    });
    expect(await authenticate(texts)).toEqual({ success: true });
    expect(during).toBe(true);
    expect(useAppLock.getState().authenticating).toBe(false);
    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledWith({
      promptMessage: 'Unlock',
      cancelLabel: 'Cancel',
      disableDeviceFallback: false,
    });
  });

  it('authenticate: a throwing module is a failure, and one prompt at a time', async () => {
    jest.mocked(LocalAuthentication.authenticateAsync).mockRejectedValueOnce(new Error('boom'));
    expect(await authenticate(texts)).toEqual({ success: false, error: 'unknown' });
    expect(useAppLock.getState().authenticating).toBe(false);

    useAppLock.setState({ authenticating: true });
    expect(await authenticate(texts)).toEqual({ success: false, error: 'app_cancel' });
    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledTimes(1);
  });
});
