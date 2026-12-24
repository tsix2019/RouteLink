import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { kvStorage } from './storage';

/** Automatic configuration backups to the phone (more → backup → history). */
export interface BackupHistorySettings {
  /** Save a backup before a risky change is applied (at most one per router every 10 minutes). */
  beforeChanges: boolean;
  /** Save one a week, checked when the app opens and in the background check. */
  weekly: boolean;
  /** How many backups are kept per router; the oldest go first. */
  keep: number;
}

export const DEFAULT_BACKUP_HISTORY: BackupHistorySettings = { beforeChanges: true, weekly: false, keep: 10 };

export const KEEP_CHOICES = [3, 5, 10, 20, 50] as const;

interface State extends BackupHistorySettings {
  set(patch: Partial<BackupHistorySettings>): void;
}

export const useBackupHistorySettings = create<State>()(
  persist(
    (set) => ({
      ...DEFAULT_BACKUP_HISTORY,
      set: (patch) => set(patch),
    }),
    {
      name: 'routelink.backup-history',
      version: 1,
      storage: kvStorage,
      partialize: ({ beforeChanges, weekly, keep }) => ({ beforeChanges, weekly, keep }),
    },
  ),
);
