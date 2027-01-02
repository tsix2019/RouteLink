import { isIPv4 } from '@/utils/net';

import type { RouterConnection } from '../../connection/types';
import { UbusError } from '../../ubus/errors';
import type { UciSection } from '../../uci';
import { ActionError } from '../action-error';
import { exec } from '../proxy/types';
import { serviceAction } from '../services';

/** Where miniupnpd keeps its mappings when upnpd names no file (the package's default config). */
export const DEFAULT_LEASE_FILE = '/var/run/miniupnpd.leases';

/** Where a mapping was read, which is also how revokeUpnp names it to the router. */
export type UpnpLeaseRef =
  /**
   * A rule from luci-app-upnp's get_status: `token` is its `num`, what delete_rule takes. delete_rule
   * removes lease file line `num`, so that only names this mapping while every rule has its lease line
   * (`revocable`): then rules and lines are in the same order.
   */
  | { via: 'luci'; token: number; revocable: boolean }
  /** A line (1-based) of miniupnpd's lease file, read directly where luci-app-upnp does not answer. */
  | { via: 'file'; file: string; line: number };

/** A port a LAN device opened through UPnP IGD / NAT-PMP / PCP. */
export interface UpnpLease {
  ref: UpnpLeaseRef;
  proto: 'tcp' | 'udp';
  extPort: number;
  ip: string;
  intPort: number;
  /** Unix seconds; unset when the mapping does not expire (or no lease records it). */
  expiresAt?: number;
  /** The description the device gave; empty when none is known. */
  description: string;
}

const validPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;

/** An upnpd section that turns miniupnpd on. */
export const upnpSectionOn = (s: UciSection) => s['.type'] === 'upnpd' && s.enabled === '1';

/** upnpd's `upnp_lease_file`, or the package default. */
export function upnpLeaseFile(upnpd: UciSection[]): string {
  const v = upnpd.find((s) => s['.type'] === 'upnpd')?.upnp_lease_file;
  return typeof v === 'string' && v.startsWith('/') ? v : DEFAULT_LEASE_FILE;
}

/**
 * miniupnpd writes "PROTO:EXTPORT:IP:INTPORT:EXPIRY:DESC" per line (EXPIRY in unix seconds, 0 for none);
 * the description may contain colons. Lines are numbered as in the file, blank ones included, so the
 * number is the one sed deletes.
 */
export function parseUpnpLeases(text: string, file: string): UpnpLease[] {
  const out: UpnpLease[] = [];
  text.split('\n').forEach((raw, i) => {
    const parts = raw.trim().split(':');
    if (parts.length < 6) return;
    const [proto, ext, ip, int, expiry] = parts;
    const p = proto.toLowerCase();
    const extPort = Number(ext);
    const intPort = Number(int);
    if ((p !== 'tcp' && p !== 'udp') || !validPort(extPort) || !validPort(intPort) || !isIPv4(ip)) return;
    const lease: UpnpLease = {
      ref: { via: 'file', file, line: i + 1 },
      proto: p,
      extPort,
      ip,
      intPort,
      description: parts.slice(5).join(':').trim(),
    };
    const expiresAt = Number(expiry);
    if (Number.isInteger(expiresAt) && expiresAt > 0) lease.expiresAt = expiresAt;
    out.push(lease);
  });
  return out;
}

/** The current mappings. rpcd's `file read` refuses paths behind /var/run (a link to /tmp/run): cgi-download first. */
export async function readUpnpLeases(conn: RouterConnection, file: string): Promise<UpnpLease[]> {
  let text: string;
  try {
    text = conn.cgiRead
      ? await conn.cgiRead(file)
      : ((await conn.call<{ data?: string }>('file', 'read', { path: file })).data ?? '');
  } catch (error) {
    // miniupnpd only writes the file once there is a mapping.
    if (error instanceof UbusError && (error.code === 'NOT_FOUND' || error.code === 'NO_DATA')) return [];
    throw error;
  }
  return parseUpnpLeases(text, file);
}

/** One get_status rule; `leased`: a lease file line matches it (get_status then sets `expires`). */
interface StatusRule {
  lease: UpnpLease | null;
  leased: boolean;
}

function statusRules(data: unknown, nowMs: number): StatusRule[] | null {
  const rules = data && typeof data === 'object' ? (data as { rules?: unknown }).rules : undefined;
  if (!Array.isArray(rules)) return null;
  return rules.flatMap((r): StatusRule[] => {
    if (!r || typeof r !== 'object') return [];
    const x = r as Record<string, unknown>;
    // descr may be empty for a matched lease; expires is set whenever one matches.
    const leased = x.expires !== undefined && x.expires !== null && x.expires !== '' && Number.isFinite(Number(x.expires));
    const token = Number(x.num);
    const proto = String(x.proto).toLowerCase();
    const extPort = Number(x.extport);
    const intPort = Number(x.intport);
    const ip = String(x.intaddr);
    const valid =
      Number.isInteger(token) &&
      token >= 1 &&
      (proto === 'tcp' || proto === 'udp') &&
      validPort(extPort) &&
      validPort(intPort) &&
      isIPv4(ip);
    if (!valid) return [{ lease: null, leased }];
    const lease: UpnpLease = {
      ref: { via: 'luci', token, revocable: false },
      proto,
      extPort,
      ip,
      intPort,
      description: typeof x.descr === 'string' ? x.descr.trim() : '',
    };
    const left = Number(x.expires);
    if (leased && left > 0) lease.expiresAt = Math.floor(nowMs / 1000) + Math.round(left);
    return [{ lease, leased }];
  });
}

/** Every rule get_status listed has its lease line, so `num` is also the line delete_rule removes. */
const linedUp = (rules: StatusRule[]) => rules.every((r) => r.leased);

/**
 * luci-app-upnp's `get_status`: one entry per DNAT rule in miniupnpd's chain (`num` counts them from 1),
 * with `descr` and `expires` (seconds left) where a lease file line matches it. Rules without a lease
 * line are left out (the live ruleset lists them as not in settings); while there is one, no mapping is
 * revocable. null: no rules list (an older luci-app-upnp that answers differently).
 */
export function parseUpnpStatus(data: unknown, nowMs: number): UpnpLease[] | null {
  const rules = statusRules(data, nowMs);
  if (!rules) return null;
  const revocable = linedUp(rules);
  return rules.flatMap((r) =>
    r.lease && r.leased && r.lease.ref.via === 'luci' ? [{ ...r.lease, ref: { ...r.lease.ref, revocable } }] : [],
  );
}

/** Whether revokeUpnp can remove it without risking another mapping. */
export const canRevoke = (lease: UpnpLease) => lease.ref.via === 'file' || lease.ref.revocable;

/** luci-app-upnp is not installed, or this session may not call it. */
const NO_LUCI_UPNP = new Set(['METHOD_NOT_FOUND', 'NOT_FOUND', 'PERMISSION_DENIED', 'ACCESS_DENIED']);
const refused = (error: unknown) => error instanceof UbusError && NO_LUCI_UPNP.has(error.code);

/**
 * The current mappings. Through luci-app-upnp where it answers: stock ACLs grant its get_status (which
 * reads the lease file itself) but not the lease file. Otherwise straight from the lease file.
 */
export async function getUpnpLeases(conn: RouterConnection, upnpd: UciSection[], nowMs = Date.now()): Promise<UpnpLease[]> {
  try {
    const leases = parseUpnpStatus(await conn.call('luci.upnp', 'get_status', {}), nowMs);
    if (leases) return leases;
  } catch (error) {
    if (!refused(error)) throw error;
  }
  return readUpnpLeases(conn, upnpLeaseFile(upnpd));
}

const sameMapping = (a: UpnpLease, b: UpnpLease) =>
  a.proto === b.proto && a.extPort === b.extPort && a.ip === b.ip && a.intPort === b.intPort;

async function deleteRule(conn: RouterConnection, token: number): Promise<void> {
  const r = await conn.call<{ result?: string }>('luci.upnp', 'delete_rule', { token: String(token) });
  if (r.result !== 'OK') throw new ActionError('upnp-revoke', r.result ?? 'no result');
}

/**
 * Removes one mapping the way luci-app-upnp does (its delete_rule drops line `token` of the lease file and
 * restarts miniupnpd, which restores the other mappings from the file). Numbers move as miniupnpd adds and
 * expires mappings, so they are read again first; a mapping that is already gone is left at that.
 */
export async function revokeUpnp(conn: RouterConnection, lease: UpnpLease): Promise<void> {
  const { ref } = lease;
  if (ref.via === 'luci') {
    try {
      const rules = statusRules(await conn.call('luci.upnp', 'get_status', {}), 0);
      if (!rules) throw new ActionError('upnp-revoke', 'luci.upnp get_status sent no rules list');
      const current = rules.find((r) => r.lease && sameMapping(r.lease, lease));
      if (!current?.lease || current.lease.ref.via !== 'luci') return;
      // delete_rule removes lease line `num`: only safe while rules and lease lines line up. Residual risk:
      // get_status's pattern skips miniupnpd rules with extra matches (a remote host) whose lease lines still
      // count. getExposure catches that against the live ruleset when it lists the mappings (seconds before);
      // a mapping like that added between the two reads is not seen here.
      if (!current.leased || !linedUp(rules)) throw new ActionError('upnp-revoke-unmatched');
      await deleteRule(conn, current.lease.ref.token);
    } catch (error) {
      if (error instanceof UbusError && !refused(error)) throw new ActionError('upnp-revoke', error.message);
      throw error;
    }
    return;
  }
  // Without get_status: the lease file's line, through luci-app-upnp if it takes it, else sed and a restart.
  const current = (await readUpnpLeases(conn, ref.file)).find((l) => sameMapping(l, lease));
  if (current?.ref.via !== 'file') return;
  try {
    await deleteRule(conn, current.ref.line);
    return;
  } catch (error) {
    if (!refused(error)) throw error;
  }
  const r = await exec(conn, '/bin/sed', ['-i', '-e', `${current.ref.line}d`, current.ref.file]);
  if (r.code !== 0) throw new ActionError('upnp-revoke', r.stderr.trim() || `sed exited with ${r.code}`);
  await serviceAction(conn, 'miniupnpd', 'restart');
}
