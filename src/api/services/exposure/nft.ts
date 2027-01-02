import { ALL_PORTS, exposureKey, normalizePort, type ExposureKind, type ExposureProto, type KernelItem } from './types';

/**
 * The ways in that the live ruleset (`nft --terse --json list ruleset`) opens. fw4: its WAN zone chains (input_,
 * forward_, dstnat_<zone>), the rules for src '*' in its hook chains and miniupnpd's DNAT chain, which
 * miniupnpd's package hooks into fw4's dstnat chain (`jump upnp_prerouting`). Other tables: only DNAT in nat
 * prerouting chains; an accept in another table's input chain does not get a packet past fw4's own.
 */

type Hook = 'input' | 'forward' | 'dstnat';
const HOOKS: Hook[] = ['input', 'forward', 'dstnat'];
const MAX_DEPTH = 8;

type Expr = Record<string, unknown>;
interface Rule {
  expr: Expr[];
  comment?: string;
}
interface Table {
  origin: 'firewall' | 'other';
  chains: Map<string, Rule[]>;
  /** Devices fw4 sends into a WAN zone's chains (learned from its hook chains). */
  wanDevices: Set<string>;
}
/** What a rule, and the rules that jumped to it, ask of a packet. */
interface Conditions {
  protos?: ExposureProto[];
  ports?: string[];
  /** forward: the address it goes to. */
  daddr?: string[];
  restricted: boolean;
  /** Matches an interface (in fw4's hook chains: dispatch to a zone chain). */
  iface: boolean;
  /** Names a positive ingress interface match asks for; unset when there is none, or it is negated/unreadable. */
  ifaces?: string[];
  /** Something the walk cannot read as a port being opened. */
  skip: boolean;
}
type Verdict =
  | { kind: 'accept' }
  | { kind: 'jump'; target: string }
  | { kind: 'dnat'; addr: string; port?: string }
  | { kind: 'stop' };

const obj = (v: unknown): Expr | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Expr) : undefined;
const elements = (right: unknown): unknown[] => {
  const set = obj(right)?.set;
  return Array.isArray(set) ? set : [right];
};
function addrText(v: unknown): string | null {
  // "@name": a named set, whose elements --terse leaves out.
  if (typeof v === 'string') return v.startsWith('@') ? null : v;
  const p = obj(obj(v)?.prefix);
  return p && typeof p.addr === 'string' && typeof p.len === 'number' ? `${p.addr}/${p.len}` : null;
}

const namedProto = (p: unknown): ExposureProto | undefined => (p === 'tcp' || p === 'udp' ? p : undefined);
/** The IPv4 header's protocol byte, as a number (or "0x6"). */
const IP_PROTO: Record<number, ExposureProto> = { 6: 'tcp', 17: 'udp' };
const numberedProto = (p: unknown): ExposureProto | undefined =>
  typeof p === 'number' || typeof p === 'string' ? IP_PROTO[Number(p)] : undefined;

function readL4Proto(m: Expr, c: Conditions, positive: boolean, proto = namedProto) {
  const protos = elements(m.right)
    .map(proto)
    .filter((p): p is ExposureProto => !!p);
  if (!positive || !protos.length) c.skip = true;
  else c.protos = protos;
}

function readMatch(m: Expr, c: Conditions, hook: Hook) {
  const positive = m.op === undefined || m.op === '==' || m.op === 'in';
  const left = obj(m.left);
  const payload = obj(left?.payload);
  const meta = obj(left?.meta);
  if (payload) {
    // A raw match: miniupnpd tests the IPv4 protocol byte as `@nh,72,8`. Other raw payloads are skipped below.
    if (payload.base === 'nh' && payload.offset === 72 && payload.len === 8) {
      readL4Proto(m, c, positive, numberedProto);
      return;
    }
    const protocol = String(payload.protocol);
    const field = String(payload.field);
    if (protocol === 'tcp' || protocol === 'udp' || protocol === 'th') {
      if (protocol !== 'th') c.protos = [protocol];
      if (field !== 'dport') {
        c.restricted = true; // source port, flags
        return;
      }
      const ports = elements(m.right)
        .map(normalizePort)
        .filter((p): p is string => !!p);
      if (!positive || !ports.length) c.skip = true;
      else c.ports = ports;
      return;
    }
    if ((protocol === 'ip' && field === 'protocol') || (protocol === 'ip6' && field === 'nexthdr')) {
      readL4Proto(m, c, positive); // the same as meta l4proto
      return;
    }
    if (protocol === 'ip' || protocol === 'ip6') {
      if (field === 'daddr' && hook === 'forward' && positive) {
        const addrs = elements(m.right)
          .map(addrText)
          .filter((a): a is string => !!a);
        if (addrs.length) {
          c.daddr = addrs;
          return;
        }
      }
      c.restricted = true; // source address, or which of the router's addresses
      return;
    }
    if (protocol === 'ether' || protocol === 'vlan') {
      c.restricted = true;
      return;
    }
    c.skip = true; // icmp, esp, igmp, …: no port
    return;
  }
  if (meta) {
    const key = String(meta.key);
    if (key === 'nfproto') return;
    if (key === 'l4proto') {
      readL4Proto(m, c, positive);
      return;
    }
    if (key === 'iifname' || key === 'iif' || key === 'oifname' || key === 'oif') {
      c.iface = true;
      if (positive && (key === 'iifname' || key === 'iif')) {
        const names = elements(m.right).filter((n): n is string => typeof n === 'string');
        if (names.length) c.ifaces = names;
      }
      return;
    }
    c.restricted = true; // time of day, marks, …
    return;
  }
  if (obj(left?.ct)) return; // connection state: still a way in
  c.restricted = true; // bit tests (tcp flags) and the like
}

function verdictOf(key: string | undefined, value: unknown, origin: Table['origin'] = 'firewall'): Verdict | undefined {
  if (key === 'accept') return { kind: 'accept' };
  if (key === 'jump' || key === 'goto') return { kind: 'jump', target: String(obj(value)?.target ?? '') };
  if (key === 'dnat') {
    const d = obj(value);
    if (typeof d?.addr !== 'string') return { kind: 'stop' };
    const port = normalizePort(d.port);
    return port ? { kind: 'dnat', addr: d.addr, port } : { kind: 'dnat', addr: d.addr };
  }
  // A DNAT to the router itself: fw4 writes it for a port forward without dest_ip. Other programs' redirects
  // (transparent proxies, DNS) are not ways in.
  if (key === 'redirect' && origin === 'firewall') {
    const port = normalizePort(obj(value)?.port);
    return port ? { kind: 'dnat', addr: 'router', port } : { kind: 'dnat', addr: 'router' };
  }
  if (['drop', 'reject', 'return', 'queue', 'snat', 'masquerade', 'redirect'].includes(key ?? ''))
    return { kind: 'stop' };
  return undefined;
}

interface Emit {
  c: Conditions;
  hook: Hook;
  chain: string;
  origin: Table['origin'];
  targets: string[];
  intPort?: string;
  name?: string;
}

function emit(out: KernelItem[], e: Emit) {
  // No port and no protocol: not a port being opened (ct status dnat, loopback, …).
  if (!e.c.protos && !e.c.ports) return;
  const kind: ExposureKind =
    e.hook !== 'dstnat' ? 'rule' : e.origin === 'firewall' && e.chain.startsWith('upnp') ? 'upnp' : 'forward';
  for (const proto of e.c.protos ?? (['tcp', 'udp'] as const)) {
    for (const extPort of e.c.ports ?? [ALL_PORTS]) {
      for (const target of e.targets) {
        out.push({
          kind,
          proto,
          extPort,
          target,
          intPort: e.intPort ?? extPort,
          restricted: e.c.restricted,
          origin: kind === 'upnp' ? 'upnp' : e.origin,
          ...(e.name ? { name: e.name } : {}),
        });
      }
    }
  }
}

/** Interface names as nft matches them: a trailing `*` is a prefix ("eth*"), on either side. */
function sameDevice(a: string, b: string): boolean {
  const pa = a.endsWith('*') ? a.slice(0, -1) : null;
  const pb = b.endsWith('*') ? b.slice(0, -1) : null;
  if (pa !== null && pb !== null) return pa.startsWith(pb) || pb.startsWith(pa);
  if (pa !== null) return b.startsWith(pa);
  if (pb !== null) return a.startsWith(pb);
  return a === b;
}
const fromWanDevice = (t: Table, name: string) => [...t.wanDevices].some((d) => sameDevice(d, name));

function walk(t: Table, chain: string, hook: Hook, inherited: Conditions, path: string[], out: KernelItem[]) {
  if (path.includes(chain) || path.length > MAX_DEPTH) return;
  // fw4's hook chains dispatch to the zone chains (walked on their own) and hold the rules for src '*'.
  const hookChain = t.origin === 'firewall' && path.length === 0 && (HOOKS as string[]).includes(chain);
  for (const rule of t.chains.get(chain) ?? []) {
    const c: Conditions = { ...inherited };
    let verdict: Verdict | undefined;
    for (const e of rule.expr) {
      const [key, value] = Object.entries(e)[0] ?? [];
      if (key === 'match') readMatch(obj(value) ?? {}, c, hook);
      else if (key === 'limit') c.restricted = true;
      else if (key === 'vmap') c.skip = true;
      else verdict = verdictOf(key, value, t.origin);
      if (verdict || c.skip) break;
    }
    if (!verdict || c.skip || verdict.kind === 'stop' || (hookChain && c.iface)) continue;
    const base = { c, hook, chain, origin: t.origin, name: rule.comment?.replace(/^!fw4: /, '') };
    if (verdict.kind === 'accept') {
      if (hook === 'input') emit(out, { ...base, targets: ['router'] });
      else if (hook === 'forward') emit(out, { ...base, targets: c.daddr ?? ['zone:*'] });
      continue;
    }
    if (verdict.kind === 'dnat') {
      // Another program's DNAT that only matches LAN interfaces (a DNS hijack) is not a way in from the WAN.
      if (t.origin === 'other' && c.ifaces && t.wanDevices.size && !c.ifaces.some((n) => fromWanDevice(t, n))) continue;
      if (hook === 'dstnat') emit(out, { ...base, targets: [verdict.addr], intPort: verdict.port });
      continue;
    }
    const target = verdict.target;
    if (t.origin === 'firewall') {
      const toZone = /^accept_to_(.+)$/.exec(target);
      if (toZone) {
        if (hook === 'forward') emit(out, { ...base, targets: c.daddr ?? [`zone:${toZone[1]}`] });
        continue;
      }
      if (/^accept_from_/.test(target)) {
        if (hook === 'input') emit(out, { ...base, targets: ['router'] });
        continue;
      }
      if (/^(reject|drop)_|^handle_reject$/.test(target)) continue;
    }
    // Except miniupnpd's DNAT chain: its package hooks `jump upnp_prerouting` into fw4's dstnat chain.
    if (hookChain && !(hook === 'dstnat' && target.startsWith('upnp'))) continue;
    // miniupnpd's filter rules repeat its DNAT rules: only the latter are listed.
    if (target.startsWith('upnp') && hook !== 'dstnat') continue;
    walk(t, target, hook, c, [...path, chain], out);
  }
}

/** fw4 writes some rules once per address family: one unrestricted copy makes the port open. */
function dedupe(items: KernelItem[]): KernelItem[] {
  const byKey = new Map<string, KernelItem>();
  for (const i of items) {
    const key = exposureKey(i);
    const seen = byKey.get(key);
    if (seen) seen.restricted &&= i.restricted;
    else byKey.set(key, { ...i });
  }
  return [...byKey.values()];
}

/** fw4's hook chains send a device's packets to a zone with `iifname "dev" jump input_<zone>` and the like. */
function learnWanDevices(fw4: Table, wanZones: Set<string>): Set<string> {
  const devices = new Set<string>();
  const targets = new Set([...wanZones].flatMap((z) => HOOKS.map((h) => `${h}_${z}`)));
  for (const hook of HOOKS) {
    for (const rule of fw4.chains.get(hook) ?? []) {
      const c: Conditions = { restricted: false, iface: false, skip: false };
      let to: string | undefined;
      for (const e of rule.expr) {
        const [key, value] = Object.entries(e)[0] ?? [];
        if (key === 'match') readMatch(obj(value) ?? {}, c, hook);
        const v = verdictOf(key, value);
        if (v?.kind === 'jump') to = v.target;
      }
      if (to && targets.has(to)) for (const n of c.ifaces ?? []) devices.add(n);
    }
  }
  return devices;
}

const none = (): Conditions => ({ restricted: false, iface: false, skip: false });

export function parseNftExposure(json: unknown, wanZones: Iterable<string>): { checked: boolean; items: KernelItem[] } {
  const list = obj(json)?.nftables;
  if (!Array.isArray(list)) return { checked: false, items: [] };
  const tables = new Map<string, Table>();
  const tableOf = (family: unknown, name: unknown) => {
    const id = `${String(family)} ${String(name)}`;
    const existing = tables.get(id);
    if (existing) return existing;
    const t: Table = { origin: id === 'inet fw4' ? 'firewall' : 'other', chains: new Map(), wanDevices: new Set() };
    tables.set(id, t);
    return t;
  };
  const natChains: { table: Table; chain: string }[] = [];
  for (const o of list) {
    const table = obj(obj(o)?.table);
    const chain = obj(obj(o)?.chain);
    const rule = obj(obj(o)?.rule);
    if (table) tableOf(table.family, table.name);
    if (chain && chain.type === 'nat' && chain.hook === 'prerouting') {
      natChains.push({ table: tableOf(chain.family, chain.table), chain: String(chain.name) });
    }
    if (rule) {
      const t = tableOf(rule.family, rule.table);
      const name = String(rule.chain);
      const rules = t.chains.get(name) ?? [];
      rules.push({
        expr: Array.isArray(rule.expr) ? rule.expr.flatMap((e) => (obj(e) ? [obj(e)!] : [])) : [],
        ...(typeof rule.comment === 'string' ? { comment: rule.comment } : {}),
      });
      t.chains.set(name, rules);
    }
  }
  const fw4 = tables.get('inet fw4');
  if (!fw4) return { checked: false, items: [] };
  const wan = new Set(wanZones);
  const devices = learnWanDevices(fw4, wan);
  for (const t of tables.values()) t.wanDevices = devices;
  const out: KernelItem[] = [];
  for (const hook of HOOKS) walk(fw4, hook, hook, none(), [], out);
  for (const zone of wan) for (const hook of HOOKS) walk(fw4, `${hook}_${zone}`, hook, none(), [], out);
  for (const n of natChains) if (n.table !== fw4) walk(n.table, n.chain, 'dstnat', none(), [], out);
  return { checked: true, items: dedupe(out) };
}
