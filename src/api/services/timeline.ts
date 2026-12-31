import type { RouterConnection } from '../connection/types';
import { agentEvents, type AgentEvent } from './agent';
import { agentOutages, type Outage } from './agent-diag';

/** Raw data of the unified timeline (design E): the plugin's events and outage log for a range. */

export interface TimelineQuery {
  start: number;
  end: number;
  /** One device's events (filtered by the plugin). Outages belong to no device and are left out then. */
  mac?: string;
  /** Also read the outage log (plugins with the latency module). */
  outages?: boolean;
  /** At most this many events, newest first. */
  max?: number;
}

export interface TimelineData {
  /** Newest first, every type: unknown names in `types` would fail the whole call on older plugins. */
  events: AgentEvent[];
  /** Outages that start inside the range: the ones the timeline shows. */
  outages: Outage[];
  /** Every outage the plugin returned for the range, also those that began before it: they fold the WAN events. */
  foldOutages: Outage[];
  /** The range holds more events than `max`: the oldest are missing. */
  truncated: boolean;
}

/** Events per call: the plugin's own limit (MAX_EVENTS_OUT in routelinkd). */
const PAGE = 1000;
export const TIMELINE_MAX = 3000;

async function readEvents(conn: RouterConnection, q: TimelineQuery, max: number) {
  const events: AgentEvent[] = [];
  let count = 0;
  for (let offset = 0; offset < max; offset += PAGE) {
    const limit = Math.min(PAGE, max - offset);
    const page = await agentEvents(conn, { start: q.start, end: q.end, mac: q.mac, limit, offset });
    count = page.count;
    events.push(...page.events);
    if (events.length >= page.count || page.events.length < limit) break;
  }
  return { events, truncated: count > events.length };
}

export async function getTimeline(conn: RouterConnection, q: TimelineQuery): Promise<TimelineData> {
  const [ev, all] = await Promise.all([
    readEvents(conn, q, q.max ?? TIMELINE_MAX),
    q.outages && !q.mac
      ? agentOutages(conn, { start: q.start, end: q.end }).then((log) => log.outages)
      : Promise.resolve([]),
  ]);
  const outages = all.filter((o) => o.start >= q.start && o.start < q.end);
  return { events: ev.events, outages, foldOutages: all, truncated: ev.truncated };
}
