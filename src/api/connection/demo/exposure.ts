import type { UciSection } from '../../uci';
import type { DemoDevice, DemoState } from './state';

/**
 * The security checkup's exposure list on the demo router: miniupnpd's lease file and luci-app-upnp's view
 * of it, the live ruleset as fw4 would compile the demo's firewall settings (so edits show up at once),
 * miniupnpd's chains, and the table a BitTorrent client on the NAS added for itself (the one way in the
 * settings don't know).
 */

type Handler = (state: DemoState, params: Record<string, unknown>, now: number) => unknown;
type Expr = Record<string, unknown>;

/** upnpd's lease file (the package default). */
export const DEMO_LEASE_FILE = '/var/run/miniupnpd.leases';
const WAN_DEVICE = 'pppoe-wan';
/** The console opened its online-play port through UPnP. */
const UPNP_HOST = 'Nintendo-Switch';
const TORRENT_HOST = 'NAS';
const TORRENT_PORT = 51413;

export function createDemoUpnpLeases(devices: DemoDevice[], nowMs: number): string[] {
  const host = devices.find((d) => d.hostname === UPNP_HOST)!;
  return [`UDP:3074:${host.ip}:3074:${Math.floor(nowMs / 1000) + 3 * 3600}:Switch Online`];
}

export const demoLeaseFile = (s: DemoState) => `${s.upnpLeases.join('\n')}\n`;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const words = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).flatMap((x) => String(x).split(/\s+/)).filter(Boolean);
/** fw4's protocols for a section; only tcp and udp open ports. */
function protocols(v: unknown): string[] {
  const list = words(v).length ? words(v) : ['tcp', 'udp'];
  return [...new Set(list.flatMap((p) => (p === 'tcpudp' ? ['tcp', 'udp'] : p === 'tcp' || p === 'udp' ? [p] : [])))];
}
const match = (left: unknown, right: unknown, op = '=='): Expr => ({ match: { op, left, right } });
const payload = (protocol: string, field: string) => ({ payload: { protocol, field } });
const meta = (key: string) => ({ meta: { key } });
const COUNTER: Expr = { counter: { packets: 0, bytes: 0 } };
const ACCEPT: Expr = { accept: null };
function portValue(port: string): number | { range: number[] } {
  const [a, b] = port.replace(':', '-').split('-').map(Number);
  return b === undefined ? a : { range: [a, b] };
}
function portMatch(protos: string[], port: string): Expr[] {
  return protos.length === 1
    ? [match(payload(protos[0], 'dport'), portValue(port))]
    : [match(meta('l4proto'), { set: protos }), match(payload('th', 'dport'), portValue(port))];
}
const addrMatch = (field: 'saddr' | 'daddr', list: string[]): Expr[] =>
  list.length ? [match(payload('ip', field), list.length === 1 ? list[0] : { set: list })] : [];
const upnpActive = (s: DemoState) => s.uci.upnpd?.config?.enabled === '1' && !!s.services.miniupnpd?.running;

/** What `nft --terse --json list ruleset` prints on the demo router. */
export function demoNftRuleset(s: DemoState): string {
  const out: unknown[] = [
    { metainfo: { version: '1.1.1', release_name: 'Commodore Bullmoose #2', json_schema_version: 1 } },
  ];
  let handle = 1;
  const table = (family: string, name: string) => out.push({ table: { family, name, handle: handle++ } });
  const chain = (family: string, t: string, name: string, base: Expr = {}) =>
    out.push({ chain: { family, table: t, name, handle: handle++, ...base } });
  const rule = (family: string, t: string, c: string, expr: Expr[], comment?: string) =>
    out.push({ rule: { family, table: t, chain: c, handle: handle++, expr, ...(comment ? { comment } : {}) } });
  const fw = (c: string, expr: Expr[], comment?: string) => rule('inet', 'fw4', c, expr, comment);

  const sections: UciSection[] = Object.values(s.uci.firewall ?? {}).filter((x) => x.enabled !== '0');
  const of = (type: string) => sections.filter((x) => x['.type'] === type);
  const wan = of('zone')
    .filter((z) => z.masq === '1' || z.name === 'wan')
    .map((z) => str(z.name));
  const upnp = upnpActive(s);
  const HOOK_CHAINS = ['input', 'forward', 'dstnat'];

  table('inet', 'fw4');
  chain('inet', 'fw4', 'input', { type: 'filter', hook: 'input', prio: 0, policy: 'drop' });
  chain('inet', 'fw4', 'forward', { type: 'filter', hook: 'forward', prio: 0, policy: 'drop' });
  chain('inet', 'fw4', 'dstnat', { type: 'nat', hook: 'prerouting', prio: -100, policy: 'accept' });
  for (const z of wan) for (const c of HOOK_CHAINS) chain('inet', 'fw4', `${c}_${z}`);
  if (upnp) {
    chain('inet', 'fw4', 'upnp_forward');
    chain('inet', 'fw4', 'upnp_prerouting');
  }

  fw('input', [match(meta('iifname'), 'lo'), COUNTER, ACCEPT], '!fw4: Accept traffic from loopback');
  for (const z of wan) {
    for (const c of HOOK_CHAINS) {
      fw(c, [match(meta('iifname'), WAN_DEVICE), { jump: { target: `${c}_${z}` } }], `!fw4: Handle ${z} IPv4/IPv6 ${c} traffic`);
    }
  }
  for (const r of of('rule')) {
    const src = str(r.src);
    const protos = protocols(r.proto);
    if ((src !== '*' && !wan.includes(src)) || str(r.target).toUpperCase() !== 'ACCEPT' || !protos.length) continue;
    const dest = str(r.dest);
    const hook = dest ? 'forward' : 'input';
    const target = src === '*' ? hook : `${hook}_${src}`;
    const verdict: Expr = dest && dest !== '*' ? { jump: { target: `accept_to_${dest}` } } : ACCEPT;
    const conditions = [...addrMatch('saddr', words(r.src_ip)), ...addrMatch('daddr', words(r.dest_ip))];
    const comment = `!fw4: ${str(r.name) || r['.name']}`;
    const ports = words(r.dest_port);
    if (!ports.length) {
      fw(target, [...conditions, match(meta('l4proto'), protos.length === 1 ? protos[0] : { set: protos }), COUNTER, verdict], comment);
    }
    for (const port of ports) fw(target, [...conditions, ...portMatch(protos, port), COUNTER, verdict], comment);
  }
  for (const f of of('redirect')) {
    const src = str(f.src);
    const protos = protocols(f.proto);
    const ext = str(f.src_dport);
    if ((str(f.target) || 'DNAT').toUpperCase() !== 'DNAT' || !wan.includes(src) || !protos.length) continue;
    const internal = str(f.dest_port);
    const port = internal ? { port: portValue(internal) } : {};
    // No dest_ip: to the router itself. No src_dport: every port (a DMZ host).
    const verdict: Expr = str(f.dest_ip)
      ? { dnat: { family: 'ip', addr: str(f.dest_ip), ...port } }
      : { redirect: internal ? port : null };
    const ports = ext ? portMatch(protos, ext) : [match(meta('l4proto'), protos.length === 1 ? protos[0] : { set: protos })];
    fw(`dstnat_${src}`, [match(meta('nfproto'), 'ipv4'), ...ports, COUNTER, verdict], `!fw4: ${str(f.name) || f['.name']}`);
  }
  for (const z of wan) {
    fw(`input_${z}`, [{ jump: { target: `reject_from_${z}` } }]);
    fw(`forward_${z}`, [match({ ct: { key: 'status' } }, 'dnat', 'in'), COUNTER, ACCEPT], '!fw4: Accept port forwards');
  }
  if (upnp) {
    // miniupnpd's package hooks its chains into fw4's hook chains (nftables.d includes), not the zone chains.
    fw('forward', [{ jump: { target: 'upnp_forward' } }]);
    fw('dstnat', [{ jump: { target: 'upnp_prerouting' } }]);
    for (const line of s.upnpLeases) {
      const [proto, ext, ip, internal] = line.split(':');
      // miniupnpd matches the IPv4 protocol byte (`@nh,72,8 0x11`) and the transport header's port.
      const protoByte = match({ payload: { base: 'nh', offset: 72, len: 8 } }, proto.toLowerCase() === 'tcp' ? 6 : 17);
      fw('upnp_prerouting', [
        match(meta('iif'), WAN_DEVICE),
        protoByte,
        match(payload('th', 'dport'), Number(ext)),
        COUNTER,
        { dnat: { family: 'ip', addr: ip, port: Number(internal) } },
      ]);
      fw('upnp_forward', [
        match(meta('iif'), WAN_DEVICE),
        match(meta('oif'), 'br-lan'),
        match(payload('ip', 'daddr'), ip),
        protoByte,
        match(payload('th', 'dport'), Number(internal)),
        ACCEPT,
      ]);
    }
  }
  const nas = s.devices.find((d) => d.hostname === TORRENT_HOST)!;
  table('ip', 'transmission');
  chain('ip', 'transmission', 'prerouting', { type: 'nat', hook: 'prerouting', prio: -90, policy: 'accept' });
  rule('ip', 'transmission', 'prerouting', [
    match(meta('iifname'), WAN_DEVICE),
    match(payload('tcp', 'dport'), TORRENT_PORT),
    { dnat: { addr: nas.ip, port: TORRENT_PORT } },
  ]);
  return JSON.stringify({ nftables: out });
}

export const exposureHandlers: Record<string, Handler> = {
  // luci-app-upnp's ucode: one entry per rule in miniupnpd's chain (none while it is off), numbered from 1,
  // with the matching lease's description and the seconds it has left.
  'luci.upnp.get_status': (s, _p, now) => ({
    rules: upnpActive(s)
      ? s.upnpLeases.map((line, i) => {
          const [proto, ext, ip, internal, expiry, ...descr] = line.split(':');
          const left = Number(expiry) - Math.floor(now / 1000);
          return {
            num: String(i + 1),
            proto: proto.toUpperCase(),
            extport: Number(ext),
            intaddr: ip,
            intport: Number(internal),
            descr: descr.join(':'),
            // Every demo rule comes from a lease line, so each has `expires` (0: no expiry, or due).
            expires: Number(expiry) > 0 ? Math.max(0, left) : 0,
          };
        })
      : [],
  }),
  // luci-app-upnp: drops that line of the lease file and restarts miniupnpd. The demo's rules follow its
  // lease lines one to one, so get_status's num names the same mapping.
  'luci.upnp.delete_rule': (s, p) => {
    const line = Number(p.token);
    if (!Number.isInteger(line) || line < 1) return { result: 'Bad request' };
    s.upnpLeases.splice(line - 1, 1);
    return { result: 'OK' };
  },
};
