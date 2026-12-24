import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import {
  entriesToPrune,
  entryFileName,
  parseEntryFileName,
  sortEntries,
  type BackupReason,
  type HistoryEntry,
} from './retention';

/**
 * The automatic backup history on the phone: app documents/backup-history/<router>/<ms>-<reason>.tar.gz.
 * Kept apart from the manual backups (documents/backups) so pruning never touches a file the user saved.
 */

const root = () => new Directory(Paths.document, 'backup-history');
const folderName = (routerId: string) => routerId.replace(/[^A-Za-z0-9._-]+/g, '_') || 'router';
const folder = (routerId: string) => new Directory(root(), folderName(routerId));

export function listHistory(routerId: string): HistoryEntry[] {
  const d = folder(routerId);
  if (!d.exists) return [];
  const entries = d
    .list()
    .filter((f): f is File => f instanceof File)
    .flatMap((f) => {
      const parsed = parseEntryFileName(f.name);
      return parsed ? [{ id: f.name, routerId, uri: f.uri, size: f.size ?? 0, ...parsed }] : [];
    });
  return sortEntries(entries);
}

/** Saves a backup and deletes the oldest beyond `keep`. */
export function saveToHistory(
  routerId: string,
  bytes: Uint8Array,
  reason: BackupReason,
  keep: number,
  createdAt = Date.now(),
): HistoryEntry {
  const d = folder(routerId);
  d.create({ idempotent: true, intermediates: true });
  let file = new File(d, entryFileName(createdAt, reason));
  for (let i = 2; file.exists; i++) file = new File(d, entryFileName(createdAt, reason).replace(/\.tar\.gz$/, `-${i}.tar.gz`));
  file.create();
  file.write(bytes);
  const entry: HistoryEntry = { id: file.name, routerId, uri: file.uri, size: bytes.length, createdAt, reason };
  pruneHistory(routerId, keep);
  return entry;
}

export function pruneHistory(routerId: string, keep: number): void {
  for (const e of entriesToPrune(listHistory(routerId), keep)) deleteFromHistory(e);
}

export function deleteFromHistory(entry: Pick<HistoryEntry, 'uri'>): void {
  const file = new File(entry.uri);
  if (file.exists) file.delete();
}

export const readHistoryEntry = (entry: Pick<HistoryEntry, 'uri'>): Promise<Uint8Array> => new File(entry.uri).bytes();

/** Shares a copy named like LuCI's download, so the receiver sees which router and day it is. */
export async function shareHistoryEntry(entry: HistoryEntry, fileName: string, dialogTitle: string): Promise<void> {
  const out = new File(Paths.cache, fileName);
  if (out.exists) out.delete();
  await new File(entry.uri).copy(out);
  await Sharing.shareAsync(out.uri, { mimeType: 'application/gzip', UTI: 'org.gnu.gnu-zip-archive', dialogTitle });
}
