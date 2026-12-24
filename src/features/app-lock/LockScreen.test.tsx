import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AppState, type AppStateStatus } from 'react-native';

import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

import { LockScreen } from './LockScreen';
import { useAppLock } from './store';

const auth = jest.mocked(LocalAuthentication.authenticateAsync);

let appState: AppStateStatus = 'active';
let appStateListener: ((s: AppStateStatus) => void) | null = null;

beforeAll(() => {
  initI18n('en');
  Object.defineProperty(AppState, 'currentState', { get: () => appState, configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (s: AppStateStatus) => void;
    return { remove: () => (appStateListener = null) } as ReturnType<typeof AppState.addEventListener>;
  });
});

beforeEach(() => {
  appState = 'active';
  jest.clearAllMocks();
  auth.mockResolvedValue({ success: true });
  useAppLock.setState({ locked: true, coldStart: false, backgroundAt: 0, authenticating: false });
  useSettings.setState({ appLock: true });
});

it('asks by itself and unlocks when verified', async () => {
  await render(<LockScreen />);
  await waitFor(() => expect(useAppLock.getState().locked).toBe(false));
  expect(auth).toHaveBeenCalledTimes(1);
  expect(auth).toHaveBeenCalledWith(expect.objectContaining({ promptMessage: 'Unlock RouteLink', disableDeviceFallback: false }));
});

it('stays locked after a cancel or failure and lets the user try again', async () => {
  auth.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
  await render(<LockScreen />);
  await waitFor(() => expect(screen.getByText('Not verified. Try again.')).toBeTruthy());
  expect(useAppLock.getState().locked).toBe(true);

  auth.mockResolvedValueOnce({ success: false, error: 'lockout' });
  await fireEvent.press(screen.getByTestId('app-lock-unlock'));
  await waitFor(() => expect(screen.getByText(/Too many attempts/)).toBeTruthy());
  expect(useAppLock.getState().locked).toBe(true);

  await fireEvent.press(screen.getByTestId('app-lock-unlock'));
  await waitFor(() => expect(useAppLock.getState().locked).toBe(false));
  expect(auth).toHaveBeenCalledTimes(3);
});

it('waits for the app to be in front before asking (background launch)', async () => {
  appState = 'background';
  await render(<LockScreen />);
  expect(auth).not.toHaveBeenCalled();
  appState = 'active';
  await act(async () => appStateListener?.('active'));
  await waitFor(() => expect(useAppLock.getState().locked).toBe(false));
  expect(auth).toHaveBeenCalledTimes(1);
});

it('biometrics removed but a passcode is left: retry (the system offers the passcode)', async () => {
  auth.mockResolvedValueOnce({ success: false, error: 'not_enrolled' });
  await render(<LockScreen />);
  await waitFor(() => expect(screen.getByText('Not verified. Try again.')).toBeTruthy());
  expect(useSettings.getState().appLock).toBe(true);
  expect(useAppLock.getState().locked).toBe(true);
});

it('a device without any screen lock turns the lock off instead of shutting the user out', async () => {
  auth.mockResolvedValueOnce({ success: false, error: 'not_enrolled' });
  jest.mocked(LocalAuthentication.getEnrolledLevelAsync).mockResolvedValueOnce(LocalAuthentication.SecurityLevel.NONE);
  await render(<LockScreen />);
  await waitFor(() => expect(screen.getByText(/no longer has a screen lock/)).toBeTruthy());
  expect(useSettings.getState().appLock).toBe(false);

  await fireEvent.press(screen.getByTestId('app-lock-unlock'));
  expect(useAppLock.getState().locked).toBe(false);
  expect(auth).toHaveBeenCalledTimes(1);
});
