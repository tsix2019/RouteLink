import { DemoConnection } from './connection/demo/connection';
import { BEFORE_APPLY_WAIT_MS, setBeforeApply, stageAndApply, uci } from './uci';

const change = [uci.set('system', 'cfg01e48a', { hostname: 'x' })];
const fast = { sleep: async () => undefined };

describe('stageAndApply before-apply hook', () => {
  afterEach(() => setBeforeApply(null));

  it('asks before rollback changes and direct ones marked risky, not other direct ones', async () => {
    const seen: string[] = [];
    setBeforeApply((_conn, ctx) => {
      seen.push(ctx.appliedAt === undefined ? 'before' : 'late');
      return Promise.resolve();
    });
    const conn = new DemoConnection(2026, Date.now, 0);
    await stageAndApply(conn, change, { mode: 'rollback', ...fast });
    await stageAndApply(conn, change, { mode: 'direct' });
    await stageAndApply(conn, change, { mode: 'direct', backup: true });
    await stageAndApply(conn, change, { mode: 'rollback', backup: false, ...fast });
    expect(seen).toEqual(['before', 'before']);
  });

  it('applies only after the backup is done', async () => {
    const order: string[] = [];
    const conn = new DemoConnection(2026, Date.now, 0);
    const call = conn.call.bind(conn);
    jest.spyOn(conn, 'call').mockImplementation((o, m, p, opt) => {
      order.push(`${o}.${m}`);
      return call(o, m, p, opt);
    });
    setBeforeApply(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            order.push('backup');
            resolve();
          }, 20),
        ),
    );
    await stageAndApply(conn, change, { mode: 'direct', backup: true });
    expect(order).toEqual(['backup', 'uci.apply']);
  });

  it('does not wait longer than the cap, and a failing backup does not stop the change', async () => {
    jest.useFakeTimers();
    try {
      const conn = new DemoConnection(2026, Date.now, 0);
      let ctxSeen: { appliedAt?: number } = {};
      setBeforeApply((_c, ctx) => {
        ctxSeen = ctx;
        return new Promise(() => undefined);
      });
      const done = stageAndApply(conn, change, { mode: 'direct', backup: true });
      await jest.advanceTimersByTimeAsync(BEFORE_APPLY_WAIT_MS);
      await expect(done).resolves.toEqual({ status: 'applied' });
      expect(ctxSeen.appliedAt).toBeDefined();

      setBeforeApply(() => Promise.reject(new Error('offline')));
      await expect(stageAndApply(conn, change, { mode: 'direct', backup: true })).resolves.toEqual({
        status: 'applied',
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
