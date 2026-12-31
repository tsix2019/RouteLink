/**
 * Plugin 1.2.0: traffic anomalies against the traffic lab.
 *
 * - The lab client holds 160 connections to the lab server's hold port: a `conns_high` event (value ≥ 150,
 *   not severe) follows within a few minutes, and a webhook channel subscribed to `anomaly` gets the notice.
 * - The client uploads more than it downloaded in the last hour (at least 40 MiB): an `upload_high` event.
 * Spikes need an hour of history first; core/anomaly's unit tests cover them.
 * A device is alerted once an hour per kind: a run within an hour of an earlier one only checks the event
 * that is still cooling down.
 *
 * Needs the plugin test router with the plugin installed and the traffic lab. Another router instance
 * (RL_AGENT_NAME / RL_AGENT_NET / RL_AGENT_PORT in the scripts): set ROUTER_URL, ROUTER_CONTAINER,
 * LAB_CLIENT, LAB_SERVER and LAB_SERVER_IP.
 */
import { execFileSync } from 'node:child_process';

import { nodeHttpClient } from '../../src/api/http/node';
import { UbusSession } from '../../src/api/ubus/session';
import { answeredProbes, waitForProbes } from './lab-probes';

const ROUTER_URL = process.env.ROUTER_URL ?? 'http://127.0.0.1:18280';
const ROUTER = process.env.ROUTER_CONTAINER ?? 'routelink-agent-owrt';
const CLIENT = process.env.LAB_CLIENT ?? 'routelink-lab-client';
const SERVER = process.env.LAB_SERVER ?? 'routelink-lab-server';
const SERVER_IP = process.env.LAB_SERVER_IP ?? '172.41.0.10';
const RUN = Date.now().toString(36);
const MIB = 1024 * 1024;
/** The most the upload case sends: with more, the lab's other traffic of the last hour is in the way. */
const MAX_UPLOAD = 150 * MIB;
/** Above the longest inner waits (conns: 240 s + 150 s; upload: 120 s of curl + 240 s). */
const TEST_TIMEOUT = 480_000;

const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const sh = (container: string, cmd: string) =>
  execFileSync('docker', ['exec', container, 'sh', '-c', cmd], { env, encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

const session = new UbusSession(
  { http: nodeHttpClient, baseUrl: ROUTER_URL },
  { username: 'root', password: process.env.ROUTER_PASSWORD ?? 'routelink-test' },
);
const call = <T>(method: string, params?: Record<string, unknown>) => session.call<T>('routelink', method, params);
const uci = (cmds: string) => sh(ROUTER, `${cmds}; uci commit routelink; reload_config`);

interface AgentEvent {
  ts: number;
  type: string;
  mac?: string;
  value?: number;
  severe?: boolean;
}
interface Hook {
  path: string;
  type: string;
  body: string;
}

/** Polls fn every second until it returns something, at most `seconds`. */
async function waitFor<T>(what: string, seconds: number, fn: () => Promise<T | undefined> | T | undefined): Promise<T> {
  for (let i = 0; i < seconds; i++) {
    const v = await fn();
    if (v !== undefined) return v;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** What the lab server's webhook receiver got for this run's channel. */
const hooks = (): Hook[] =>
  (JSON.parse(sh(SERVER, 'wget -qO- http://127.0.0.1:8080/hook')) as Hook[]).filter((h) =>
    h.path.includes(`anom-${RUN}`),
  );

let mac = '';
let supported = false;
let savedTargets = '';

const anomalies = async (type: string, from: number) =>
  (await call<{ events: AgentEvent[] }>('events', { start: from, end: now() + 1, types: [type], mac })).events;

beforeAll(async () => {
  mac = sh(CLIENT, 'cat /sys/class/net/eth0/address').toUpperCase();
  const info = await call<{ capabilities: string[]; modules: string[] }>('info');
  supported = info.capabilities.includes('anomaly');
  if (!supported) return;
  expect(info.modules).toContain('anomaly'); // on by default
  // the device must be known to the daemon
  sh(CLIENT, `curl -s -o /dev/null http://${SERVER_IP}:8080/1000`);
  // push messages wait while the daemon sees an outage: probe the lab server (see control.agent.ts)
  savedTargets = sh(ROUTER, 'uci -q get routelink.probe.target || true');
  const from = now() - 600;
  const before = await answeredProbes(call, SERVER_IP, from);
  uci(
    `uci -q delete routelink.rlanom; uci set routelink.rlanom=notify; uci set routelink.rlanom.type=webhook; ` +
      `uci set routelink.rlanom.enabled=1; uci set routelink.rlanom.url=http://${SERVER_IP}:8080/hook/anom-${RUN}; ` +
      `uci add_list routelink.rlanom.events=anomaly; ` +
      `uci set routelink.probe=probe; uci -q delete routelink.probe.target; uci add_list routelink.probe.target=${SERVER_IP}`,
  );
  await waitForProbes(call, SERVER_IP, from, before + 1);
});

afterAll(() => {
  if (!supported) return;
  sh(CLIENT, "pkill -f '[/]tmp/rl-hold.py'; true");
  const restore = savedTargets
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `uci add_list routelink.probe.target=${t}; `)
    .join('');
  uci(`uci -q delete routelink.rlanom; uci -q delete routelink.probe.target; ${restore}true`);
});

describe('traffic anomalies', () => {
  it('lists anomaly events with a value and a severity', async () => {
    if (!supported) return console.warn('skipped: this plugin build has no anomaly detection');
    const r = await call<{ count: number; events: AgentEvent[] }>('events', {
      start: now() - 86_400,
      end: now() + 1,
      types: ['traffic_spike', 'upload_high', 'conns_high'],
    });
    expect(r.count).toBeGreaterThanOrEqual(0);
    for (const e of r.events) {
      expect(typeof e.value).toBe('number');
      expect(typeof e.severe).toBe('boolean');
    }
  });

  it('flags 160 open connections and pushes the notice', async () => {
    if (!supported) return;
    const earlier = await anomalies('conns_high', now() - 3600);
    if (earlier.length) {
      expect(earlier[0].value).toBeGreaterThanOrEqual(150);
      expect(earlier[0].severe).toBe(false);
      return console.warn('conns_high is cooling down from an earlier run: checked that event only');
    }
    const started = now();
    sh(
      CLIENT,
      `cat > /tmp/rl-hold.py <<'EOF'
import socket, time
socks = [socket.create_connection(('${SERVER_IP}', 9000)) for _ in range(160)]
print('holding', len(socks), flush=True)
time.sleep(600)
EOF
nohup python3 /tmp/rl-hold.py >/tmp/rl-hold.log 2>&1 &`,
    );
    // sampled every 30 s, judged when the minute closes
    const [e] = await waitFor('a conns_high event', 240, async () => {
      const got = await anomalies('conns_high', started - 60);
      return got.length ? got : undefined;
    });
    expect(e.value).toBeGreaterThanOrEqual(150);
    expect(e.severe).toBe(false);
    // the batch goes a minute after its first event
    const sent = await waitFor('the anomaly notice', 150, () => {
      const got = hooks().filter((h) => /connections open|个连接/.test(h.body));
      return got.length ? got : undefined;
    });
    const count = Number(/(\d+) ?(?:connections open|个连接)/.exec(sent[0].body)?.[1]);
    expect(count).toBeGreaterThanOrEqual(150);
    sh(CLIENT, "pkill -f '[/]tmp/rl-hold.py'; true");
  }, TEST_TIMEOUT);

  it('flags a large upload', async () => {
    if (!supported) return;
    const cooling = await anomalies('upload_high', now() - 3600);
    if (cooling.length) {
      console.warn('upload_high is cooling down from an earlier run: checked that event only');
    } else {
      // more than the client downloaded in the last hour, so that the upload is most of its traffic
      const s = await call<{ devices: { mac: string; rx: number; tx: number }[] }>('summary', {
        start: now() - 3600,
        end: now() + 60,
        class: 'internet',
      });
      const rx = s.devices.find((d) => d.mac === mac)?.rx ?? 0;
      const bytes = Math.max(40 * MIB, rx + 8 * MIB);
      if (bytes > MAX_UPLOAD) {
        // earlier test files (the limits tests move tens of GB) leave the download this large for an hour
        return console.warn(
          `skipped: the client downloaded ${Math.round(rx / MIB)} MiB in the last hour, too much for a ` +
            `45 % upload share (uploading ${Math.round(bytes / MIB)} MiB would be needed; the cap is ${MAX_UPLOAD / MIB} MiB)`,
        );
      }
      sh(
        CLIENT,
        `head -c ${bytes} /dev/zero | curl -s -m 120 -o /dev/null -X POST --data-binary @- http://${SERVER_IP}:8080/`,
      );
    }
    const [e] = await waitFor('an upload_high event', 240, async () => {
      const got = await anomalies('upload_high', now() - 3600);
      return got.length ? got : undefined;
    });
    expect(e.value).toBeGreaterThanOrEqual(30 * MIB);
    expect(e.severe).toBe(e.value! >= 200 * MIB);
  }, TEST_TIMEOUT);
});
