/** Rules for the automatic backup history; pure so they can be tested without files. */

export type BackupReason = 'before-change' | 'weekly' | 'manual';

export const REASONS: readonly BackupReason[] = ['before-change', 'weekly', 'manual'];

export interface HistoryEntry {
  /** The file name, unique within the router's folder. */
  id: string;
  routerId: string;
  /** ms since the epoch */
  createdAt: number;
  reason: BackupReason;
  size: number;
  uri: string;
}

/** At most one backup before changes per router in this window. */
export const BEFORE_CHANGE_INTERVAL_MS = 10 * 60_000;
export const WEEK_MS = 7 * 24 * 3600_000;

/** `<ms>-<reason>.tar.gz`: the file name carries everything the list shows apart from the size. */
export const entryFileName = (createdAt: number, reason: BackupReason) => `${createdAt}-${reason}.tar.gz`;

export function parseEntryFileName(name: string): { createdAt: number; reason: BackupReason } | null {
  const m = /^(\d+)-([a-z-]+)(?:-\d+)?\.tar\.gz$/.exec(name);
  if (!m || !REASONS.includes(m[2] as BackupReason)) return null;
  return { createdAt: Number(m[1]), reason: m[2] as BackupReason };
}

/** Newest first. */
export const sortEntries = <T extends Pick<HistoryEntry, 'createdAt' | 'id'>>(entries: T[]): T[] =>
  [...entries].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));

/** What to delete so that the newest `keep` remain (at least one is always kept). */
export function entriesToPrune<T extends Pick<HistoryEntry, 'createdAt' | 'id'>>(entries: T[], keep: number): T[] {
  return sortEntries(entries).slice(Math.max(1, Math.floor(keep)));
}

/** A backup before a change is skipped when any backup of this router is younger than 10 minutes. */
export function beforeChangeDue(entries: Pick<HistoryEntry, 'createdAt'>[], now: number): boolean {
  return !entries.some((e) => e.createdAt <= now && now - e.createdAt < BEFORE_CHANGE_INTERVAL_MS);
}

/** The weekly backup is due when the newest backup of any kind is a week old (or there is none). */
export function weeklyDue(entries: Pick<HistoryEntry, 'createdAt'>[], now: number): boolean {
  const newest = Math.max(-Infinity, ...entries.map((e) => e.createdAt).filter((t) => t <= now));
  return now - newest >= WEEK_MS;
}
