import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useBackupHistorySettings } from '@/state/backup-history';

import { weeklyBackupIfDue } from './auto';

/** The weekly backup of the active router, checked whenever the app comes to the front with it connected. */
export function useWeeklyBackup(): void {
  const { connection, status } = useActiveRouter();
  const weekly = useBackupHistorySettings((s) => s.weekly);
  const [active, setActive] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!weekly || !active || status !== 'ready' || !connection) return;
    // Not at the very first moment: the screens' own queries go first.
    const timer = setTimeout(() => void weeklyBackupIfDue(connection), 5_000);
    return () => clearTimeout(timer);
  }, [weekly, active, status, connection]);
}
