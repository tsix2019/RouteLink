import {
  isValidTarget,
  parseNslookup,
  parsePing,
  parseTraceroute,
  toolCommand,
  type Hop,
  type NslookupResult,
  type PingSummary,
  type Tool,
  type ToolOptions,
} from '@/features/diagnostics/tools';

import type { RouterConnection } from '../connection/types';
import { ActionError } from './action-error';

/** DG-2: runs a diagnostic tool on a router through `file exec` (LuCI's diagnostics ACL, no plugin). */

export type ToolResult = { tool: Tool; code: number; output: string; ms: number } & (
  | { tool: 'ping'; summary: PingSummary }
  | { tool: 'traceroute'; summary: Hop[] }
  | { tool: 'nslookup'; summary: NslookupResult }
);

/** Long enough for 20 pings or 20 traceroute hops (design §18.2). */
export const TOOL_TIMEOUT_MS = 60_000;

export async function runTool(
  conn: RouterConnection,
  tool: Tool,
  target: string,
  o: ToolOptions = {},
  now: () => number = Date.now,
): Promise<ToolResult> {
  if (!isValidTarget(target) || (o.server && !isValidTarget(o.server))) throw new ActionError('target-invalid');
  const { command, params } = toolCommand(tool, target, o);
  const started = now();
  const r = await conn.call<{ code?: number; stdout?: string; stderr?: string }>(
    'file',
    'exec',
    { command, params },
    { timeoutMs: TOOL_TIMEOUT_MS },
  );
  const ms = now() - started;
  // busybox prints traceroute's header and most errors on stderr.
  const output = [r.stderr ?? '', r.stdout ?? ''].filter(Boolean).join('\n');
  const code = r.code ?? 0;
  switch (tool) {
    case 'ping':
      return { tool, code, output, ms, summary: parsePing(output) };
    case 'traceroute':
      return { tool, code, output, ms, summary: parseTraceroute(output) };
    case 'nslookup':
      return { tool, code, output, ms, summary: parseNslookup(output) };
  }
}

// ---- the router's own HTTPS request (design D, step 5) ----

export type HttpError = 'resolve' | 'connect' | 'timeout' | 'tls' | 'other';

export type HttpProbe =
  | { ran: false }
  | {
      ran: true;
      tool: 'curl' | 'uclient-fetch';
      /** The site answered (any HTTP status). */
      ok: boolean;
      status?: number;
      error?: HttpError;
      /** What the tool said, for the evidence line. */
      detail?: string;
      ms: number;
    };

/** curl's --max-time and uclient-fetch's -T; the ubus call waits a little longer. */
const HTTP_SECONDS = 8;
const CURL_ERRORS: Record<number, HttpError> = {
  6: 'resolve',
  7: 'connect',
  28: 'timeout',
  35: 'tls',
  51: 'tls',
  58: 'tls',
  60: 'tls',
};
/** curl could not read its CA bundle (no ca-bundle package): the router's setup, not the site. */
const CURL_NO_CA = 77;
/** uclient-fetch built without a TLS library (no libustream-*ssl / -tls package). */
const FETCH_NO_TLS = /SSL support not available/i;
const FETCH_PROGRESS = /^(Downloading|Connecting|Writing to|Download completed|Redirected)/;

type ExecOutput = { code: number; stdout: string; stderr: string };

/** Null when the command is missing or not allowed: that says nothing about the site. */
async function execOrNull(conn: RouterConnection, command: string, params: string[]): Promise<ExecOutput | null> {
  try {
    const r = await conn.call<{ code?: number; stdout?: string; stderr?: string }>(
      'file',
      'exec',
      { command, params },
      { timeoutMs: (HTTP_SECONDS + 7) * 1000 },
    );
    const code = r.code ?? 0;
    return code >= 126 ? null : { code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  } catch {
    return null;
  }
}

/** The last line of uclient-fetch's messages that is not progress (as routelinkd's notify.c reads it). */
function fetchMessage(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !FETCH_PROGRESS.test(l));
  return lines[lines.length - 1] ?? '';
}

function classifyFetch(message: string): HttpError {
  if (/timed? ?out/i.test(message)) return 'timeout';
  if (/resolve|bad address|host not found/i.test(message)) return 'resolve';
  if (/ssl|tls|certificate/i.test(message)) return 'tls';
  if (/connect|refused|unreachable|hung up/i.test(message)) return 'connect';
  return 'other';
}

/**
 * One HTTPS request from the router to the site's root: curl when installed and usable, else
 * uclient-fetch. Stock LuCI ACLs grant neither command, so on most routers both calls are refused and the
 * result is `ran: false`; the probe only runs where another package (or a custom ACL) grants them. A router whose
 * tool has no TLS support or CA bundle is `ran: false` too: its own setup says nothing about the site.
 */
export async function httpProbe(
  conn: RouterConnection,
  host: string,
  now: () => number = Date.now,
): Promise<HttpProbe> {
  if (!isValidTarget(host)) throw new ActionError('target-invalid');
  const url = `https://${host.trim()}/`;
  let started = now();
  const curl = await execOrNull(conn, '/usr/bin/curl', [
    '-sI',
    '-o',
    '/dev/null',
    '-w',
    '%{http_code}',
    '--max-time',
    String(HTTP_SECONDS),
    url,
  ]);
  if (curl && curl.code !== CURL_NO_CA) {
    const ms = now() - started;
    const status = Number(curl.stdout.trim());
    if (curl.code === 0) return { ran: true, tool: 'curl', ok: true, ...(status > 0 ? { status } : {}), ms };
    return {
      ran: true,
      tool: 'curl',
      ok: false,
      error: CURL_ERRORS[curl.code] ?? 'other',
      detail: `curl exit ${curl.code}`,
      ms,
    };
  }
  started = now();
  const fetched = await execOrNull(conn, '/bin/uclient-fetch', ['--spider', '-T', String(HTTP_SECONDS), url]);
  // Without TLS support it cannot ask an HTTPS site anything.
  if (!fetched || FETCH_NO_TLS.test(`${fetched.stderr}\n${fetched.stdout}`)) return { ran: false };
  const ms = now() - started;
  const http = /HTTP error (\d{3})/.exec(fetched.stderr);
  if (fetched.code === 0 || http) {
    return { ran: true, tool: 'uclient-fetch', ok: true, ...(http ? { status: Number(http[1]) } : {}), ms };
  }
  const message = fetchMessage(fetched.stderr);
  return {
    ran: true,
    tool: 'uclient-fetch',
    ok: false,
    error: classifyFetch(message),
    detail: message || `exit ${fetched.code}`,
    ms,
  };
}
