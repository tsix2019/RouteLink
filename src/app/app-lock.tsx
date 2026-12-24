import { useEffect } from 'react';
import { BackHandler } from 'react-native';

import { LockScreen } from '@/features/app-lock/LockScreen';

/** The lock after a return from the background (see useAppLockGate); back does not leave it. */
export default function AppLockRoute() {
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);
  return <LockScreen />;
}
