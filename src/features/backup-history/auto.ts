import { DEMO_ROUTER_ID } from '@/api/connection/demo/connection';
import type { RouterConnection } from '@/api/connection/types';
import { downloadBackup } from '@/api/services/backup';
import { setBeforeApply, type ApplyContext } from '@/api/uci';
import { useBackupHistorySettings } from '@/state/backup-history';

import { beforeChangeDue, weeklyDue, type BackupReason, type HistoryEntry } from './retention';
import { seedDemoHistory } from './demo';
import { listHistory, saveToHistory } from './store';

/** Listeners for the history screen: a backup was saved in the background. */
const listeners = new Set<() => void>();
export function onHistoryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const changed = () => listeners.forEach((l) => l());

/** One download per router at a time: two quick applies share the first one's backup. */
const inFlight = new Map<string, Promise<HistoryEntry | null>>();

export function historyOf(routerId: string, now = Date.now()): HistoryEntry[] {
  if (routerId === DEMO_ROUTER_ID) seedDemoHistory(useBackupHistorySettings.getState().keep, now);
  return listHistory(routerId);
}

/** Downloads a backup and adds it to the router's history (pruning the oldest). */
export async function backupNow(conn: RouterConnection, reason: BackupReason, now = Date.now): Promise<HistoryEntry> {
  const bytes = await downloadBackup(conn);
  const entry = saveToHistory(conn.routerId, bytes, reason, useBackupHistorySettings.getState().keep, now());
  changed();
  return entry;
}

/**
 * Before a risky change (the hook in `stageAndApply`): a backup unless one is younger than 10 minutes. A download
 * that only finished after the change was applied may already hold the new settings, so it is dropped.
 */
export function backupBeforeChange(
  conn: RouterConnection,
  ctx: ApplyContext,
  now = Date.now,
): Promise<HistoryEntry | null> | undefined {
  if (!useBackupHistorySettings.getState().beforeChanges || !conn.downloadBackup) return undefined;
  const running = inFlight.get(conn.routerId);
  if (running) return running;
  if (!beforeChangeDue(historyOf(conn.routerId, now()), now())) return undefined;
  const started = now();
  const job = downloadBackup(conn)
    .then((bytes) => {
      if (ctx.appliedAt !== undefined && now() > ctx.appliedAt) return null;
      const entry = saveToHistory(conn.routerId, bytes, 'before-change', useBackupHistorySettings.getState().keep, started);
      changed();
      return entry;
    })
    .catch(() => null)
    .finally(() => inFlight.delete(conn.routerId));
  inFlight.set(conn.routerId, job);
  return job;
}

/** The weekly backup, when it is switched on and due; never throws. */
export async function weeklyBackupIfDue(conn: RouterConnection, now = Date.now): Promise<HistoryEntry | null> {
  if (!useBackupHistorySettings.getState().weekly || !conn.downloadBackup) return null;
  if (!weeklyDue(historyOf(conn.routerId, now()), now())) return null;
  return backupNow(conn, 'weekly', now).catch(() => null);
}

/** At app start: every risky apply backs up first. */
export function installAutoBackup(): void {
  setBeforeApply((conn, ctx) => backupBeforeChange(conn, ctx));
}
