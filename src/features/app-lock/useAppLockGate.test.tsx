import { act, render } from '@testing-library/react-native';
import * as ScreenCapture from 'expo-screen-capture';
import { AppState, Platform, Text, type AppStateStatus } from 'react-native';

import { useSettings } from '@/state/settings';

import { useAppLock } from './store';
import { APP_LOCK_ROUTE, useAppLockGate } from './useAppLockGate';

let mockPath = '/overview';
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, usePathname: () => mockPath }));

let appStateListener: ((s: AppStateStatus) => void) | null = null;
const setAppState = (s: AppStateStatus) => act(async () => appStateListener?.(s));

function Probe() {
  const { inline, cover } = useAppLockGate();
  return <Text>{`inline:${inline} cover:${cover}`}</Text>;
}

beforeAll(() => {
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (s: AppStateStatus) => void;
    return { remove: () => (appStateListener = null) } as ReturnType<typeof AppState.addEventListener>;
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPath = '/overview';
  useAppLock.setState({ locked: false, coldStart: false, backgroundAt: null, authenticating: false });
  useSettings.setState({ appLock: true, appLockDelayMin: 0 });
});

it('a cold start with the lock on shows only the lock screen, then the app', async () => {
  const view = await render(<Probe />);
  expect(view.getByText('inline:true cover:false')).toBeTruthy();
  expect(mockRouter.push).not.toHaveBeenCalled();
  await act(async () => useAppLock.getState().unlock());
  expect(view.getByText('inline:false cover:false')).toBeTruthy();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it('off: nothing is locked or hidden', async () => {
  useSettings.setState({ appLock: false });
  const view = await render(<Probe />);
  expect(view.getByText('inline:false cover:false')).toBeTruthy();
  await setAppState('background');
  await setAppState('active');
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(ScreenCapture.enableAppSwitcherProtectionAsync).not.toHaveBeenCalled();
  expect(ScreenCapture.disableAppSwitcherProtectionAsync).toHaveBeenCalled();
});

it('leaving the app pushes the lock route above everything, and unlocking leaves it', async () => {
  useAppLock.setState({ locked: false });
  useSettings.setState({ appLock: false });
  const view = await render(<Probe />);
  await act(async () => useSettings.setState({ appLock: true }));
  expect(ScreenCapture.enableAppSwitcherProtectionAsync).toHaveBeenCalledWith(1);

  await setAppState('background');
  expect(mockRouter.push).toHaveBeenCalledWith(APP_LOCK_ROUTE);
  expect(view.getByText('inline:false cover:true')).toBeTruthy();

  mockPath = APP_LOCK_ROUTE;
  await view.rerender(<Probe />);
  expect(view.getByText('inline:false cover:false')).toBeTruthy();

  await act(async () => useAppLock.getState().unlock());
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

it('a lock route opened while unlocked (e.g. a link) closes itself', async () => {
  useSettings.setState({ appLock: false });
  mockPath = APP_LOCK_ROUTE;
  mockRouter.canGoBack.mockReturnValueOnce(false);
  await render(<Probe />);
  expect(mockRouter.replace).toHaveBeenCalledWith('/');
});

it('Android blanks Recents with FLAG_SECURE while the lock is on', async () => {
  const os = Platform.OS;
  Object.defineProperty(Platform, 'OS', { get: () => 'android', configurable: true });
  try {
    useSettings.setState({ appLock: false });
    await render(<Probe />);
    expect(ScreenCapture.allowScreenCaptureAsync).toHaveBeenCalledWith('app-lock');
    await act(async () => useSettings.setState({ appLock: true }));
    expect(ScreenCapture.preventScreenCaptureAsync).toHaveBeenCalledWith('app-lock');
    expect(ScreenCapture.enableAppSwitcherProtectionAsync).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { get: () => os, configurable: true });
  }
});
