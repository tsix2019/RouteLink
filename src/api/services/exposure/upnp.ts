import { isIPv4 } from '@/utils/net';

import type { RouterConnection } from '../../connection/types';
import { UbusError } from '../../ubus/errors';
import type { UciSection } from '../../uci';
import { ActionError } from '../action-error';
import { exec } from '../proxy/types';
import { serviceAction } from '../services';

/** Where miniupnpd keeps its mappings when upnpd names no file (the package's default config). */
export const DEFAULT_LEASE_FILE = '/var/run/miniupnpd.leases';

/** A port a LAN device opened through UPnP IGD / NAT-PMP / PCP, as miniupnpd's lease file records it. */
export interface UpnpLease {
  /** The lease file it is in. */
  file: string;
  /** 1-based line in that file: what luci-app-upnp's delete_rule removes. */
  line: number;
  proto: 'tcp' | 'udp';
  extPort: number;
  ip: string;
  intPort: number;
  /** Unix seconds; unset when the mapping does not expire. */
  expiresAt?: number;
  description: string;
}

const validPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;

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
      file,
      line: i + 1,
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

const sameMapping = (a: UpnpLease, b: UpnpLease) =>
  a.proto === b.proto && a.extPort === b.extPort && a.ip === b.ip && a.intPort === b.intPort;

/** luci-app-upnp is not installed, or this session may not call it. */
const NO_LUCI_UPNP = new Set(['METHOD_NOT_FOUND', 'NOT_FOUND', 'PERMISSION_DENIED', 'ACCESS_DENIED']);

/**
 * Removes one mapping the way luci-app-upnp does: drop its line from the lease file and restart miniupnpd,
 * which restores the other mappings from the file. Lines move as miniupnpd adds and expires mappings, so
 * the file is read again first; a mapping that is already gone is left at that.
 */
export async function revokeUpnp(conn: RouterConnection, lease: UpnpLease): Promise<void> {
  const current = (await readUpnpLeases(conn, lease.file)).find((l) => sameMapping(l, lease));
  if (!current) return;
  try {
    const r = await conn.call<{ result?: string }>('luci.upnp', 'delete_rule', { token: String(current.line) });
    if (r.result && r.result !== 'OK') throw new ActionError('upnp-revoke', r.result);
    return;
  } catch (error) {
    if (!(error instanceof UbusError && NO_LUCI_UPNP.has(error.code))) throw error;
  }
  const r = await exec(conn, '/bin/sed', ['-i', '-e', `${current.line}d`, current.file]);
  if (r.code !== 0) throw new ActionError('upnp-revoke', r.stderr.trim() || `sed exited with ${r.code}`);
  await serviceAction(conn, 'miniupnpd', 'restart');
}
