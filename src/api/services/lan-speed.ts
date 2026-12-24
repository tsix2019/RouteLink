import type { BulkTransfer, RouterConnection } from '@/api/connection/types';
import type { UbusResult } from '@/api/ubus/types';

/**
 * Phone ↔ router throughput (LAN test). Works without the plugin: the download repeats one of LuCI's static
 * files, which uhttpd serves without a login, and the upload goes to the package manager's upload file
 * through cgi-upload (the only tmpfs path stock ACLs let a login write). Each upload replaces the file, so
 * the router holds at most a few chunks in RAM; an empty upload at the end leaves the file empty.
 */

export const LAN_DOWNLOAD_PATH = '/luci-static/resources/ui.js';
/** uhttpd's index page (a few hundred bytes), for round trips. */
export const LAN_PROBE_PATH = '/';
export const LAN_UPLOAD_TARGETS = ['/tmp/upload.ipk', '/tmp/upload.apk'] as const;

export class LanSpeedUnavailable extends Error {
  constructor() {
    super('no bulk transport to this router');
    this.name = 'LanSpeedUnavailable';
  }
}

function bulkOf(conn: RouterConnection): BulkTransfer {
  if (!conn.bulk) throw new LanSpeedUnavailable();
  return conn.bulk;
}

/** Whether this connection can carry the test at all (a pinned certificate cannot be checked by fetch). */
export const hasLanTransport = (conn: RouterConnection | null | undefined): boolean => !!conn?.bulk;

const granted = (r: UbusResult | undefined) => !!r?.ok && (r.data as { access?: boolean }).access === true;

/** The upload file this login may write through cgi-upload, or null (then only the download is measured). */
export async function lanUploadTarget(conn: RouterConnection): Promise<string | null> {
  const results = await conn.batch([
    { object: 'session', method: 'access', params: { scope: 'cgi-io', object: 'upload', function: 'write' } },
    ...LAN_UPLOAD_TARGETS.map((path) => ({
      object: 'session',
      method: 'access',
      params: { scope: 'file', object: path, function: 'write' },
    })),
  ]);
  if (!granted(results[0])) return null;
  return LAN_UPLOAD_TARGETS.find((_, i) => granted(results[1 + i])) ?? null;
}

export const lanProbe = (conn: RouterConnection, signal?: AbortSignal) =>
  bulkOf(conn).probe(LAN_PROBE_PATH, signal);

export const lanDownload = (conn: RouterConnection, onBytes: (n: number) => void, signal?: AbortSignal) =>
  bulkOf(conn).download(LAN_DOWNLOAD_PATH, onBytes, signal);

export const lanUpload = (conn: RouterConnection, target: string, data: Uint8Array, signal?: AbortSignal) =>
  bulkOf(conn).upload(target, data, signal);

/** The test data would otherwise stay in the router's RAM until the next upload or reboot. */
export const lanUploadCleanup = (conn: RouterConnection, target: string) =>
  bulkOf(conn).upload(target, new Uint8Array(0));
