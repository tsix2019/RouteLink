import {
  BEFORE_CHANGE_INTERVAL_MS,
  beforeChangeDue,
  entriesToPrune,
  entryFileName,
  parseEntryFileName,
  WEEK_MS,
  weeklyDue,
} from './retention';

const at = (createdAt: number, id = `${createdAt}`) => ({ createdAt, id });

describe('backup history retention', () => {
  it('keeps the newest N', () => {
    const entries = [at(3), at(1), at(5), at(2), at(4)];
    expect(entriesToPrune(entries, 3).map((e) => e.createdAt)).toEqual([2, 1]);
    expect(entriesToPrune(entries, 10)).toEqual([]);
    expect(entriesToPrune(entries, 5)).toEqual([]);
  });

  it('always keeps at least one', () => {
    expect(entriesToPrune([at(1), at(2)], 0).map((e) => e.createdAt)).toEqual([1]);
  });

  it('breaks ties by id so the same file is pruned every time', () => {
    expect(entriesToPrune([at(1, 'a'), at(1, 'b')], 1).map((e) => e.id)).toEqual(['a']);
  });

  it('backs up before a change at most every 10 minutes', () => {
    const now = 1_000_000_000;
    expect(beforeChangeDue([], now)).toBe(true);
    expect(beforeChangeDue([at(now - BEFORE_CHANGE_INTERVAL_MS + 1)], now)).toBe(false);
    expect(beforeChangeDue([at(now - BEFORE_CHANGE_INTERVAL_MS)], now)).toBe(true);
    // A clock that went backwards does not block backups forever.
    expect(beforeChangeDue([at(now + 60_000)], now)).toBe(true);
  });

  it('makes the weekly backup a week after the newest one', () => {
    const now = 5 * WEEK_MS;
    expect(weeklyDue([], now)).toBe(true);
    expect(weeklyDue([at(now - WEEK_MS + 1)], now)).toBe(false);
    expect(weeklyDue([at(now - WEEK_MS), at(now - 2 * WEEK_MS)], now)).toBe(true);
  });

  it('keeps time and reason in the file name', () => {
    expect(entryFileName(1766534400000, 'before-change')).toBe('1766534400000-before-change.tar.gz');
    expect(parseEntryFileName('1766534400000-before-change.tar.gz')).toEqual({
      createdAt: 1766534400000,
      reason: 'before-change',
    });
    expect(parseEntryFileName('1766534400000-weekly-2.tar.gz')).toEqual({ createdAt: 1766534400000, reason: 'weekly' });
    expect(parseEntryFileName('backup-OpenWrt-2026-12-24.tar.gz')).toBeNull();
    expect(parseEntryFileName('1-unknown.tar.gz')).toBeNull();
  });
});
