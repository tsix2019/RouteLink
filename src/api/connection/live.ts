import { base64ToBytes } from '@/utils/base64';
import { normalizeBaseUrl } from '@/utils/url';

import { NativeError } from '../http/errors';
import type { HttpClient, TlsOptions } from '../http/types';
import { ProtocolError, UbusError } from '../ubus/errors';
import type { AuthMode, Session } from '../ubus/login';
import { UbusSession, type CallOptions } from '../ubus/session';
import type { UbusCall, UbusResult } from '../ubus/types';
import type { BulkTransfer, RouterConnection } from './types';

export interface LiveConnectionConfig {
  routerId: string;
  baseUrl: string;
  username: string;
  password: string;
  authMode?: AuthMode;
  /** Pinned certificate fingerprint (lower-case hex). Without it, the system trust store decides. */
  tlsSha256?: string;
  /** nativeHttpClient in the app, nodeHttpClient in scripts and integration tests. */
  http: HttpClient;
  onLogin?: (session: Session) => void;
  /** Streaming fetch for bulk transfers (expo/fetch in the app); without it there is no `bulk`. */
  fetch?: typeof fetch;
}

/** Package installs download dependencies on the router; give them time. */
const CGI_EXEC_TIMEOUT_MS = 180_000;
const BACKSLASH = String.fromCharCode(92);

/** cgi-io splits the command line at unescaped whitespace: escape it (and backslashes) like LuCI's fs.exec_direct. */
export function cgiCommand(argv: string[]): string {
  return argv
    .map((a) =>
      a
        .split(BACKSLASH)
        .join(BACKSLASH + BACKSLASH)
        .replace(/(\s)/g, `${BACKSLASH}$1`),
    )
    .join(' ');
}

/** Any HTTP answer (even 404) or TLS handshake means the router is up. No credentials are sent. */
export async function pingRouter(
  http: HttpClient,
  baseUrl: string,
  tls: TlsOptions = { mode: 'system' },
): Promise<boolean> {
  try {
    await http.request({ url: `${baseUrl}/`, method: 'GET', timeoutMs: 1_500, tls });
    return true;
  } catch (error) {
    return !(error instanceof NativeError && error.isConnectivity());
  }
}

const BOUNDARY = '----RouteLinkSpeed7d1c';

/** cgi-upload reads the session and the target before the data, in this order (as LuCI's ui.js sends them). */
export function uploadBody(sid: string, target: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const field = (name: string, value: string) =>
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const head = enc.encode(
    field('sessionid', sid) +
      field('filename', target) +
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="filedata"; filename="speedtest.bin"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n',
  );
  const tail = enc.encode(`\r\n--${BOUNDARY}--\r\n`);
  const body = new Uint8Array(head.length + data.length + tail.length);
  body.set(head, 0);
  body.set(data, head.length);
  body.set(tail, head.length + data.length);
  return body;
}

/** The LAN throughput test's transfers: static files from uhttpd, and cgi-upload with the session. */
class FetchBulk implements BulkTransfer {
  private n = 0;

  constructor(
    private readonly fetch: typeof globalThis.fetch,
    private readonly baseUrl: string,
    private readonly session: UbusSession,
  ) {}

  /** A query string the static file handler ignores keeps every caching layer out of the way. */
  private url(path: string) {
    return `${this.baseUrl}${path}?rl=${Date.now().toString(36)}${(this.n++).toString(36)}`;
  }

  /** A GET, not a HEAD: after HEAD answers uhttpd's keep-alive connections stall the next downloads. */
  async probe(path: string, signal?: AbortSignal): Promise<void> {
    const r = await this.fetch(this.url(path), { cache: 'no-store', signal });
    if (!r.ok) throw new ProtocolError(r.status, `HTTP ${r.status} from ${path}`);
    await r.arrayBuffer();
  }

  async download(path: string, onBytes: (n: number) => void, signal?: AbortSignal): Promise<void> {
    const r = await this.fetch(this.url(path), { cache: 'no-store', signal });
    if (!r.ok) throw new ProtocolError(r.status, `HTTP ${r.status} from ${path}`);
    const reader = r.body?.getReader();
    if (!reader) {
      onBytes((await r.arrayBuffer()).byteLength);
      return;
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      onBytes(value.byteLength);
    }
  }

  async upload(target: string, data: Uint8Array, signal?: AbortSignal): Promise<void> {
    const send = async (s: Session) => {
      const r = await this.fetch(`${this.baseUrl}/cgi-bin/cgi-upload`, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}` },
        body: uploadBody(s.sid, target, data),
        signal,
      });
      return { status: r.status, text: await r.text() };
    };
    const first = await this.session.ensureSession();
    let res = await send(first);
    // As in cgiPost: 403 is either an expired session or an ACL denial.
    if (res.status === 403 && !/ACL/.test(res.text)) res = await send(await this.session.renewSession(first));
    if (res.status === 403) throw new UbusError('PERMISSION_DENIED', `cgi-upload ${target}`, res.text.trim());
    if (res.status !== 200) throw new ProtocolError(res.status, `HTTP ${res.status} from cgi-upload`);
  }
}

export class LiveConnection implements RouterConnection {
  readonly kind = 'live' as const;
  readonly routerId: string;
  readonly baseUrl: string;
  readonly tls: TlsOptions;
  private readonly session: UbusSession;
  readonly bulk?: BulkTransfer;

  constructor(private readonly cfg: LiveConnectionConfig) {
    this.routerId = cfg.routerId;
    this.baseUrl = normalizeBaseUrl(cfg.baseUrl);
    this.tls = cfg.tlsSha256 ? { mode: 'pinned', sha256: cfg.tlsSha256 } : { mode: 'system' };
    this.session = new UbusSession(
      { http: cfg.http, baseUrl: this.baseUrl, tls: this.tls },
      { username: cfg.username, password: cfg.password },
      { preferredMode: cfg.authMode, onLogin: cfg.onLogin },
    );
    // fetch cannot check a pinned (self-signed) certificate.
    const f = cfg.fetch;
    // Called unbound: some fetch implementations insist on their own `this`.
    if (f && this.tls.mode !== 'pinned') this.bulk = new FetchBulk((i, init) => f(i, init), this.baseUrl, this.session);
  }

  call<T>(object: string, method: string, params?: Record<string, unknown>, options?: CallOptions): Promise<T> {
    return this.session.call<T>(object, method, params, options);
  }

  batch(calls: UbusCall[], options?: CallOptions): Promise<UbusResult[]> {
    return this.session.batch(calls, options);
  }

  ping(): Promise<boolean> {
    return pingRouter(this.cfg.http, this.baseUrl, this.tls);
  }

  async cgiExec(argv: string[], options: { timeoutMs?: number } = {}): Promise<string> {
    return this.cgiPost(
      'cgi-exec',
      { command: cgiCommand(argv) },
      `cgi-exec ${argv[0]}`,
      options.timeoutMs ?? CGI_EXEC_TIMEOUT_MS,
    );
  }

  /** A text file through /cgi-bin/cgi-download: LuCI's own way to read files that `file read` refuses. */
  cgiRead(path: string, options: { timeoutMs?: number } = {}): Promise<string> {
    // Only labels the download, but cgi-io answers HTTP 400 to most punctuation in it, an underscore included.
    const filename = (path.slice(path.lastIndexOf('/') + 1) || 'file').replace(/[^A-Za-z0-9.-]/g, '-');
    return this.cgiPost('cgi-download', { path, filename }, `cgi-download ${path}`, options.timeoutMs ?? 10_000);
  }

  /** sysupgrade's backup archive; binary, so the body travels base64-encoded. */
  async downloadBackup(): Promise<Uint8Array> {
    return base64ToBytes(await this.cgiPost('cgi-backup', {}, 'cgi-backup', 60_000, 'base64'));
  }

  private async cgiPost(
    endpoint: string,
    fields: Record<string, string>,
    label: string,
    timeoutMs: number,
    responseEncoding: 'utf8' | 'base64' = 'utf8',
  ) {
    const run = (s: Session) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
      if (s.cookie) headers.Cookie = s.cookie;
      const form = { sessionid: s.sid, ...fields };
      return this.cfg.http.request({
        url: `${this.baseUrl}/cgi-bin/${endpoint}`,
        method: 'POST',
        headers,
        tls: this.tls,
        body: Object.entries(form)
          .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
          .join('&'),
        timeoutMs,
        ...(responseEncoding === 'base64' ? { responseEncoding } : {}),
      });
    };
    // Error pages are short ASCII text, also when the body was asked for in base64.
    const errorText = (body: string) =>
      responseEncoding === 'base64' ? String.fromCharCode(...base64ToBytes(body).subarray(0, 512)) : body;
    const first = await this.session.ensureSession();
    let res = await run(first);
    // cgi-io answers 403 both for an expired session and for an ACL denial; only the first is worth a login.
    if (res.status === 403 && !/ACL/.test(errorText(res.body))) {
      res = await run(await this.session.renewSession(first));
    }
    if (res.status === 403) throw new UbusError('PERMISSION_DENIED', label, errorText(res.body).trim());
    if (res.status === 404) throw new UbusError('NOT_FOUND', label, errorText(res.body).trim());
    if (res.status !== 200) throw new ProtocolError(res.status, `HTTP ${res.status} from ${endpoint}`);
    return res.body;
  }

  /** The same session at another address; the endpoint keeps its path (/ubus or LuCI's). */
  relocated(baseUrl: string): LiveConnection {
    const moved = new LiveConnection({
      ...this.cfg,
      baseUrl,
      authMode: this.session.current?.mode ?? this.cfg.authMode,
      onLogin: undefined,
    });
    const current = this.session.current;
    if (current) {
      moved.session.adopt({ ...current, endpoint: moved.baseUrl + current.endpoint.slice(this.baseUrl.length) });
    }
    return moved;
  }

  /** A second session to the same router; it logs in on first use with the mode that worked here. */
  fork(): LiveConnection {
    return new LiveConnection({
      ...this.cfg,
      authMode: this.session.current?.mode ?? this.cfg.authMode,
      onLogin: undefined,
    });
  }
}
