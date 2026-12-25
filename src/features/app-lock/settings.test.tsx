import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import type { ReactNode } from 'react';

import AppLockSettings from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/app-lock';
import { initI18n } from '@/i18n';
import { DEFAULT_SETTINGS, useSettings } from '@/state/settings';

const mockToast = jest.fn();
jest.mock('@/ui/Toast', () => ({ useToast: () => mockToast }));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children) };
});

const auth = jest.mocked(LocalAuthentication.authenticateAsync);
const toggle = () => screen.getByRole('switch');

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  jest.clearAllMocks();
  auth.mockResolvedValue({ success: true });
  useSettings.setState({ appLock: DEFAULT_SETTINGS.appLock, appLockDelayMin: DEFAULT_SETTINGS.appLockDelayMin });
});

it('is off by default and turns on after one successful check', async () => {
  expect(useSettings.getState().appLock).toBe(false);
  await render(<AppLockSettings />);
  expect(screen.queryByTestId('applock-delay-1')).toBeNull();

  await fireEvent(toggle(), 'valueChange', true);
  await waitFor(() => expect(useSettings.getState().appLock).toBe(true));
  expect(auth).toHaveBeenCalledWith(expect.objectContaining({ promptMessage: 'Turn on App Lock' }));
  expect(screen.getByTestId('applock-delay-0')).toBeTruthy();
});

it('refuses without a sensor or an enrolled face / finger, without prompting', async () => {
  await render(<AppLockSettings />);
  jest.mocked(LocalAuthentication.isEnrolledAsync).mockResolvedValueOnce(false);
  await fireEvent(toggle(), 'valueChange', true);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.stringMatching(/Set up Face ID/), 'warning'));

  jest.mocked(LocalAuthentication.hasHardwareAsync).mockResolvedValueOnce(false);
  await fireEvent(toggle(), 'valueChange', true);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.stringMatching(/no Face ID/), 'warning'));
  expect(auth).not.toHaveBeenCalled();
  expect(useSettings.getState().appLock).toBe(false);
});

it('stays off when the check is cancelled', async () => {
  auth.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
  await render(<AppLockSettings />);
  await fireEvent(toggle(), 'valueChange', true);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Not verified. App Lock is still off.', 'warning'));
  expect(useSettings.getState().appLock).toBe(false);
});

it('turning off also needs a check, unless the device has no screen lock left', async () => {
  useSettings.setState({ appLock: true });
  auth.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
  await render(<AppLockSettings />);
  await fireEvent(toggle(), 'valueChange', false);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Not verified. App Lock is still on.', 'warning'));
  expect(useSettings.getState().appLock).toBe(true);

  auth.mockResolvedValueOnce({ success: false, error: 'passcode_not_set' });
  jest.mocked(LocalAuthentication.getEnrolledLevelAsync).mockResolvedValueOnce(LocalAuthentication.SecurityLevel.NONE);
  await fireEvent(toggle(), 'valueChange', false);
  await waitFor(() => expect(useSettings.getState().appLock).toBe(false));
});

it('picks how long the app may stay in the background', async () => {
  useSettings.setState({ appLock: true });
  await render(<AppLockSettings />);
  expect(screen.getByText('Immediately')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('applock-delay-5'));
  expect(useSettings.getState().appLockDelayMin).toBe(5);
  await fireEvent.press(screen.getByTestId('applock-delay-1'));
  expect(useSettings.getState().appLockDelayMin).toBe(1);
});
