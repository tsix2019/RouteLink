import { shouldLockOnReturn, unlockOutcome } from './policy';

describe('shouldLockOnReturn', () => {
  const t0 = 1_000_000;

  it('never locks without a trip to the background', () => {
    expect(shouldLockOnReturn(null, t0, 0)).toBe(false);
  });

  it('"immediately" locks on any return', () => {
    expect(shouldLockOnReturn(t0, t0 + 10, 0)).toBe(true);
  });

  it('waits for the chosen minutes', () => {
    expect(shouldLockOnReturn(t0, t0 + 59_999, 1)).toBe(false);
    expect(shouldLockOnReturn(t0, t0 + 60_000, 1)).toBe(true);
    expect(shouldLockOnReturn(t0, t0 + 4 * 60_000, 5)).toBe(false);
    expect(shouldLockOnReturn(t0, t0 + 5 * 60_000, 5)).toBe(true);
  });

  it('locks when the clock went backwards', () => {
    expect(shouldLockOnReturn(t0, t0 - 1, 5)).toBe(true);
  });
});

describe('unlockOutcome', () => {
  it('lets a verified user in', () => {
    expect(unlockOutcome({ success: true }, true)).toBe('unlocked');
  });

  it.each(['user_cancel', 'system_cancel', 'app_cancel', 'authentication_failed', 'timeout', 'unknown'] as const)(
    '%s offers a retry',
    (error) => {
      expect(unlockOutcome({ success: false, error }, true)).toBe('retry');
    },
  );

  it('reports a lockout', () => {
    expect(unlockOutcome({ success: false, error: 'lockout' }, true)).toBe('lockout');
  });

  it.each(['not_enrolled', 'passcode_not_set', 'not_available'] as const)(
    '%s: retry while the device still has a screen lock, give up the lock once it has none',
    (error) => {
      expect(unlockOutcome({ success: false, error }, true)).toBe('retry');
      expect(unlockOutcome({ success: false, error }, false)).toBe('no-security');
    },
  );
});
