import { DemoConnection } from '@/api/connection/demo/connection';
import { readBackup } from '@/api/backup-archive';
import { setBeforeApply, stageAndApply, uci } from '@/api/uci';
import { useBackupHistorySettings, DEFAULT_BACKUP_HISTORY } from '@/state/backup-history';

import { backupBeforeChange, historyOf, installAutoBackup, weeklyBackupIfDue } from './auto';
import type { HistoryEntry } from './retention';

// The phone's files, in memory.
const mockSaved: (HistoryEntry & { bytes: Uint8Array })[] = [];
jest.mock('./store', () => ({
  listHistory: (routerId: string) =>
    mockSaved.filter((e) => e.routerId === routerId).sort((a, b) => b.createdAt - a.createdAt),
  saveToHistory: (routerId: string, bytes: Uint8Array, reason: HistoryEntry['reason'], keep: number, createdAt: number) => {
    const entry = { id: `${createdAt}-${reason}`, routerId, uri: '', size: bytes.length, createdAt, reason, bytes };
    mockSaved.push(entry);
    const { entriesToPrune } = jest.requireActual<typeof import('./retention')>('./retention');
    for (const old of entriesToPrune(mockSaved.filter((e) => e.routerId === routerId), keep))
      mockSaved.splice(mockSaved.indexOf(old as (typeof mockSaved)[number]), 1);
    return entry;
  },
}));

/** A demo router under another id, so the demo history's seed stays out of the way. */
const Router = function (seed: number, clock: () => number, latency: number) {
  return Object.defineProperty(new DemoConnection(seed, clock, latency), 'routerId', { value: 'r1' });
} as unknown as new (seed: number, clock: () => number, latency: number) => DemoConnection;

const T0 = Date.UTC(2026, 11, 1);

describe('automatic backups', () => {
  beforeEach(() => {
    mockSaved.length = 0;
    useBackupHistorySettings.setState(DEFAULT_BACKUP_HISTORY);
  });
  afterEach(() => setBeforeApply(null));

  it('saves the configuration as it was before the change, once per 10 minutes', async () => {
    let now = T0;
    const conn = new Router(2026, () => now, 0);
    installAutoBackup();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await stageAndApply(conn, [uci.set('system', 'cfg01e48a', { hostname: 'First' })], { mode: 'direct', backup: true });
      now += 5 * 60_000;
      await stageAndApply(conn, [uci.set('system', 'cfg01e48a', { hostname: 'Second' })], { mode: 'direct', backup: true });
      expect(mockSaved).toHaveLength(1);
      expect(readBackup(mockSaved[0].bytes).get('etc/config/system')).not.toContain('First');
      expect(mockSaved[0]).toMatchObject({ reason: 'before-change', createdAt: T0 });

      now += 6 * 60_000;
      await stageAndApply(conn, [uci.set('system', 'cfg01e48a', { hostname: 'Third' })], { mode: 'direct', backup: true });
      expect(mockSaved).toHaveLength(2);
      expect(readBackup(mockSaved[1].bytes).get('etc/config/system')).toContain("hostname 'Second'");
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('shares one download between applies that overlap', async () => {
    const conn = new Router(2026, () => T0, 0);
    const a = backupBeforeChange(conn, {}, () => T0);
    const b = backupBeforeChange(conn, {}, () => T0);
    expect(a).toBe(b);
    await a;
    expect(mockSaved).toHaveLength(1);
  });

  it('drops a download that finished after the change was applied', async () => {
    const conn = new Router(2026, () => T0, 0);
    let now = T0;
    const ctx: { appliedAt?: number } = {};
    const job = backupBeforeChange(conn, ctx, () => now);
    ctx.appliedAt = now;
    now += 1;
    await expect(job).resolves.toBeNull();
    expect(mockSaved).toHaveLength(0);
  });

  it('does nothing when switched off', () => {
    useBackupHistorySettings.setState({ beforeChanges: false });
    expect(backupBeforeChange(new Router(2026, () => T0, 0), {}, () => T0)).toBeUndefined();
  });

  it('keeps only the newest N', async () => {
    useBackupHistorySettings.setState({ keep: 3, beforeChanges: true });
    const conn = new Router(2026, () => T0, 0);
    for (let i = 0; i < 5; i++) await backupBeforeChange(conn, {}, () => T0 + i * 11 * 60_000);
    expect(historyOf('r1', T0).map((e) => e.createdAt)).toEqual([4, 3, 2].map((i) => T0 + i * 11 * 60_000));
  });

  it('makes the weekly backup when it is on and a week has passed', async () => {
    const conn = new Router(2026, () => T0, 0);
    expect(await weeklyBackupIfDue(conn, () => T0)).toBeNull();
    useBackupHistorySettings.setState({ weekly: true });
    expect(await weeklyBackupIfDue(conn, () => T0)).toMatchObject({ reason: 'weekly' });
    expect(await weeklyBackupIfDue(conn, () => T0 + 6 * 24 * 3600_000)).toBeNull();
    expect(await weeklyBackupIfDue(conn, () => T0 + 7 * 24 * 3600_000)).toMatchObject({ reason: 'weekly' });
  });
});
