import type { UciSection } from '../../uci';
import type { DemoState } from './state';

/**
 * Remote access on the demo router: Tailscale logged in to a made-up tailnet with a few peers, advertising
 * nothing yet; ZeroTier on, joined to one network (and a second one waiting for approval). Keys, ids and
 * names are invented; addresses are from Tailscale's / ZeroTier's usual ranges.
 */

type Exec = (s: DemoState, args: string[], now: number) => { code: number; stdout?: string; stderr?: string };

export interface DemoRemote {
  tailscale: {
    /** NeedsLogin / Running / Stopped (tailscale down). */
    backend: 'NeedsLogin' | 'Running' | 'Stopped';
    routes: string[];
  };
  /** Networks zerotier-one has joined: id → [name, status, addresses]. */
  zerotier: Record<string, [name: string, status: string, addresses: string[]]>;
}

export const createDemoRemote = (): DemoRemote => ({
  tailscale: { backend: 'Running', routes: [] },
  zerotier: {
    '8bd5124fd6a1c2e3': ['home-lab', 'OK', ['10.147.20.1/24', 'fd8b:d512:4fd6:a1c2:e399:93ab:cd01:1/88']],
    a09acf02330ccc61: ['office', 'ACCESS_DENIED', []],
  },
});

const section = (name: string, type: string, values: Record<string, string | string[]>) =>
  ({ '.name': name, '.type': type, '.anonymous': false, ...values }) as UciSection;

export const createRemoteUci = (): Record<string, Record<string, UciSection>> => ({
  zerotier: {
    global: section('global', 'zerotier', { enabled: '1' }),
    home_lab: section('home_lab', 'network', { id: '8bd5124fd6a1c2e3', allow_managed: '1' }),
    office: section('office', 'network', { id: 'a09acf02330ccc61', allow_managed: '1' }),
  },
});

export const REMOTE_SERVICES: DemoState['services'] = {
  tailscale: { enabled: true, running: true, start: 90 },
  zerotier: { enabled: true, running: true, start: 90 },
};

export const REMOTE_FILES: Record<string, number> = {
  '/usr/sbin/tailscale': 31_457_280,
  '/etc/init.d/tailscale': 1_204,
  '/usr/bin/zerotier-cli': 2_097_152,
  '/etc/init.d/zerotier': 4_381,
};

const SELF_IPS = ['100.101.7.12', 'fd7a:115c:a1e0::4a01:70c'];
const TAILNET = 'demo-family.ts.net';
const AUTH_URL = 'https://login.tailscale.com/a/1d2e3f4a5b6c';
/** [host, os, ips, online, exit node offered, last seen]. */
const PEERS: [string, string, string, boolean, boolean, string?][] = [
  ['alex-iphone', 'iOS', '100.88.14.3', true, false],
  ['alex-macbook', 'macOS', '100.90.201.44', true, false],
  ['vps-tokyo', 'linux', '100.72.9.110', true, true],
  ['mum-ipad', 'iOS', '100.115.36.8', false, false, '2026-12-20T19:42:10Z'],
  ['nas', 'linux', '100.64.250.17', false, false, '2026-12-23T22:05:00Z'],
];

const daemonUp = (s: DemoState) => !!s.services.tailscale?.running;

function tailscaleStatus(s: DemoState) {
  const t = s.remote.tailscale;
  const exitOffered = ['0.0.0.0/0', '::/0'].every((r) => t.routes.includes(r));
  const running = t.backend === 'Running';
  return {
    Version: '1.76.6-tf7a3b8c-dirty',
    BackendState: t.backend,
    AuthURL: t.backend === 'NeedsLogin' ? AUTH_URL : '',
    TailscaleIPs: running ? SELF_IPS : null,
    Self: {
      ID: 'nDemoSelf1CNTRL',
      HostName: 'openwrt',
      DNSName: running ? `openwrt.${TAILNET}.` : '',
      OS: 'linux',
      TailscaleIPs: running ? SELF_IPS : null,
      Online: running,
      ExitNodeOption: exitOffered,
      PrimaryRoutes: running ? t.routes.filter((r) => !r.endsWith('/0')) : null,
    },
    Peer: running
      ? Object.fromEntries(
          PEERS.map(([host, os, ip, online, exit, lastSeen], i) => [
            `nodekey:demo${i}`,
            {
              ID: `nDemoPeer${i}CNTRL`,
              HostName: host,
              DNSName: `${host}.${TAILNET}.`,
              OS: os,
              TailscaleIPs: [ip],
              Online: online,
              ExitNode: false,
              ExitNodeOption: exit,
              LastSeen: lastSeen ?? '0001-01-01T00:00:00Z',
              Relay: i === 2 ? 'tok' : '',
            },
          ]),
        )
      : null,
    CurrentTailnet: running ? { Name: 'alex@example.com', MagicDNSSuffix: TAILNET, MagicDNSEnabled: true } : null,
    Health: [],
  };
}

const DOWN = { code: 1, stderr: "failed to connect to local tailscaled; it doesn't appear to be running\n" };

function tailscale(s: DemoState, args: string[]) {
  if (!daemonUp(s)) return DOWN;
  const t = s.remote.tailscale;
  const [verb, ...flags] = args;
  if (verb === 'status' && flags[0] === '--json') return { code: 0, stdout: JSON.stringify(tailscaleStatus(s)) };
  if (verb === 'debug' && flags[0] === 'prefs') {
    return { code: 0, stdout: JSON.stringify({ WantRunning: t.backend === 'Running', AdvertiseRoutes: t.routes }) };
  }
  if (verb === 'set' || verb === 'up' || verb === 'login') {
    let routes = t.routes.filter((r) => !r.endsWith('/0'));
    let exit = t.routes.includes('0.0.0.0/0');
    for (const f of flags) {
      const [name, value = ''] = f.split('=');
      if (name === '--advertise-routes') routes = value ? value.split(',') : [];
      else if (name === '--advertise-exit-node') exit = value === 'true';
      else if (name !== '--timeout') return { code: 2, stderr: `flag provided but not defined: ${name}\n` };
    }
    t.routes = [...routes, ...(exit ? ['0.0.0.0/0', '::/0'] : [])];
    if (verb === 'set') return { code: 0 };
    if (verb === 'up' && t.backend === 'Stopped') t.backend = 'Running';
    if (t.backend === 'NeedsLogin') {
      return { code: 1, stdout: `\nTo authenticate, visit:\n\n\t${AUTH_URL}\n\n`, stderr: 'timeout waiting for Tailscale service to enter a Running state\n' };
    }
    return { code: 0 };
  }
  return { code: 2, stderr: `unknown subcommand: ${verb}\n` };
}

function zerotierCli(s: DemoState, args: string[]) {
  if (!s.services.zerotier?.running) {
    return { code: 1, stderr: 'Error connecting to the ZeroTier service: connection failed\n' };
  }
  const nets = s.remote.zerotier;
  const command = args.join(' ');
  if (command === '-j info') {
    return { code: 0, stdout: JSON.stringify({ address: 'c3f2a9e018', online: true, version: '1.14.1', tcpFallbackActive: false }) };
  }
  if (command === '-j listnetworks') {
    const list = Object.entries(nets).map(([id, [name, status, addresses]], i) => ({
      id,
      nwid: id,
      name,
      status,
      type: 'PRIVATE',
      assignedAddresses: addresses,
      portDeviceName: `zt${id.slice(0, 8)}${i}`,
    }));
    return { code: 0, stdout: JSON.stringify(list) };
  }
  const [verb, id] = args;
  if ((verb === 'join' || verb === 'leave') && /^[0-9a-f]{16}$/.test(id ?? '')) {
    if (verb === 'join') nets[id] ??= ['', 'REQUESTING_CONFIGURATION', []];
    else delete nets[id];
    return { code: 0, stdout: '200 join OK\n' };
  }
  return { code: 1, stderr: 'invalid command\n' };
}

export const remoteCommands: Record<string, Exec> = {
  '/usr/sbin/tailscale': tailscale,
  '/usr/bin/zerotier-cli': zerotierCli,
};

/** Restarting zerotier joins what uci lists (the init script regenerates the networks). */
export function demoZerotierRestart(s: DemoState) {
  const ids = Object.values(s.uci.zerotier ?? {})
    .filter((x) => x['.type'] === 'network' && typeof x.id === 'string')
    .map((x) => String(x.id));
  for (const id of ids) s.remote.zerotier[id] ??= ['', 'REQUESTING_CONFIGURATION', []];
  for (const id of Object.keys(s.remote.zerotier)) if (!ids.includes(id)) delete s.remote.zerotier[id];
}
