/**
 * Plan F (homelab borrowings): the WAN address history on the plugin test router. Moves the WAN to another
 * static address and gives wan6 a delegated prefix, then puts both back. Needs the plugin test router with
 * this build of the plugin (scripts/agent-router.sh, scripts/agent-dev-install.sh).
 *
 * Another router instance (RL_AGENT_NAME / RL_AGENT_NET / RL_AGENT_PORT in the scripts): set ROUTER_URL,
 * ROUTER_CONTAINER and RL_AGENT_NET.
 */
import { execFileSync } from 'node:child_process';

import { nodeHttpClient } from '../../src/api/http/node';
import { UbusSession } from '../../src/api/ubus/session';

const ROUTER_URL = process.env.ROUTER_URL ?? 'http://127.0.0.1:18280';
const ROUTER = process.env.ROUTER_CONTAINER ?? 'routelink-agent-owrt';
/** The WAN network is 172.<RL_AGENT_NET + 1>.0.0/24 with the router at .2 (scripts/agent-router.sh). */
const WAN_NET = Number(process.env.RL_AGENT_NET ?? 40) + 1;
const ALT_IP = `172.${WAN_NET}.0.3`;
const PREFIX = '2001:db8:41::/56';
/** core/wanaddr's settle time (60 s), the refresh after netifd's event and some slack. */
const WAIT_SECONDS = 90;

const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const sh = (cmd: string) =>
  execFileSync('docker', ['exec', ROUTER, 'sh', '-c', cmd], { env, encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

const session = new UbusSession(
  { http: nodeHttpClient, baseUrl: ROUTER_URL },
  { username: 'root', password: process.env.ROUTER_PASSWORD ?? 'routelink-test' },
);
const call = <T>(method: string, params?: Record<string, unknown>) => session.call<T>('routelink', method, params);

interface WanRecord {
  ts: number;
  reason: string;
  ipv4?: string;
  prefix?: string;
}

/** Polls `wan_addresses` from t0 until a record matches. */
async function waitForRecord(t0: number, match: (r: WanRecord) => boolean): Promise<WanRecord> {
  for (let i = 0; i < WAIT_SECONDS; i++) {
    const { records } = await call<{ records: WanRecord[] }>('wan_addresses', { start: t0, end: now() + 60 });
    const hit = records.find(match);
    if (hit) return hit;
    await sleep(1000);
  }
  throw new Error('timed out waiting for the WAN address record');
}

let savedIp = '';

beforeAll(async () => {
  const info = await call<{ capabilities: string[]; roles: string[] }>('info');
  expect(info.capabilities).toContain('wan_addresses');
  expect(info.roles).toContain('gateway');
  savedIp = sh('uci -q get network.wan.ipaddr');
});

afterAll(() => {
  sh(
    `uci set network.wan.ipaddr=${savedIp}; uci -q delete network.wan6.ip6prefix; uci commit network; ` +
      'ifup wan; ifup wan6; true',
  );
});

describe('routelinkd WAN address history', () => {
  it('records the new IPv4 address after the WAN comes back up, with a wan_address event', async () => {
    const t0 = now();
    sh(`uci set network.wan.ipaddr=${ALT_IP}; uci commit network; ifup wan`);
    const rec = await waitForRecord(t0, (r) => r.ipv4 === ALT_IP);
    expect(rec.reason).toBe('redial');
    expect(rec.ts).toBeGreaterThanOrEqual(t0);
    const ev = await call<{ events: { ts: number; type: string; value?: number }[] }>('events', {
      start: t0,
      end: now() + 1,
      types: ['wan_address'],
    });
    expect(ev.events[0]).toMatchObject({ type: 'wan_address', value: 1 });
    // written when the change settled, after the time the record carries
    expect(ev.events[0].ts).toBeGreaterThanOrEqual(rec.ts);
    expect(ev.events[0].ts - rec.ts).toBeLessThan(600);
  });

  it('records a delegated prefix that appears while the WAN stays up', async () => {
    // well past the settle time after the WAN came up in the test before: this is a change, not a redial
    await sleep(10_000);
    const t0 = now();
    sh(`uci set network.wan6.ip6prefix=${PREFIX}; uci commit network; ifup wan6`);
    const rec = await waitForRecord(t0, (r) => r.prefix === PREFIX);
    expect(rec.reason).toBe('changed');
    expect(rec.ipv4).toBe(ALT_IP); // unchanged, and still in the record
  });

  it('refuses a missing or reversed range', async () => {
    const t = now();
    await expect(call('wan_addresses', { start: t })).rejects.toThrow();
    await expect(call('wan_addresses', { start: t, end: t - 1 })).rejects.toThrow();
  });
});
