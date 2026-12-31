import { FixtureConnection, ok } from '../../../test/fixture-connection';
import type { UbusCall } from '../ubus/types';
import { getTimeline } from './timeline';

const MAC = 'AA:BB:CC:00:00:01';

/** A plugin holding `total` events (one a second, counting down from 10_000), served in pages like routelinkd. */
function plugin(total: number) {
  const all = Array.from({ length: total }, (_, i) => ({ ts: 10_000 - i, type: 'device_online', mac: MAC }));
  return new FixtureConnection()
    .override('routelink.events', (call: UbusCall) => {
      const p = (call.params ?? {}) as { limit?: number; offset?: number };
      const limit = p.limit ?? 200;
      const offset = p.offset ?? 0;
      return ok({ count: total, events: all.slice(offset, offset + limit) });
    })
    .override(
      'routelink.outages',
      ok({
        count: 2,
        total_sec: 200,
        availability: null,
        outages: [
          { start: 9_000, end: 9_100, duration: 100, cause: 'redial' },
          // Began before the range: it belongs to the day before.
          { start: 100, end: 1_200, duration: 1_100, cause: 'upstream' },
        ],
      }),
    );
}

const eventCalls = (conn: FixtureConnection) => conn.calls.filter((c) => c.object === 'routelink' && c.method === 'events');

it('reads every page of the range, never with a type filter', async () => {
  const conn = plugin(2500);
  const r = await getTimeline(conn, { start: 1_000, end: 20_000 });
  expect(r.events).toHaveLength(2500);
  expect(r.truncated).toBe(false);
  expect(eventCalls(conn).map((c) => [c.params?.offset, c.params?.limit])).toEqual([
    [undefined, 1000],
    [1000, 1000],
    [2000, 1000],
  ]);
  expect(eventCalls(conn).every((c) => c.params?.types === undefined)).toBe(true);
  // Not asked for.
  expect(r.outages).toEqual([]);
  expect(r.foldOutages).toEqual([]);
  expect(conn.calls.some((c) => c.method === 'outages')).toBe(false);
});

it('stops at max and says the oldest are missing', async () => {
  const r = await getTimeline(plugin(2500), { start: 1_000, end: 20_000, max: 1200 });
  expect(r.events).toHaveLength(1200);
  expect(r.events[r.events.length - 1].ts).toBe(10_000 - 1199);
  expect(r.truncated).toBe(true);
});

it('adds the outages that start in the range, but never for one device', async () => {
  const conn = plugin(3);
  const r = await getTimeline(conn, { start: 1_000, end: 20_000, outages: true });
  expect(r.outages.map((o) => [o.start, o.cause])).toEqual([[9_000, 'redial']]);
  // The one that began earlier still folds the WAN events inside the range.
  expect(r.foldOutages.map((o) => o.start)).toEqual([9_000, 100]);
  const one = await getTimeline(conn, { start: 1_000, end: 20_000, outages: true, mac: MAC });
  expect(one.outages).toEqual([]);
  expect(one.foldOutages).toEqual([]);
  expect(conn.calls.filter((c) => c.method === 'outages')).toHaveLength(1);
  expect(eventCalls(conn).at(-1)!.params).toMatchObject({ mac: MAC });
});
