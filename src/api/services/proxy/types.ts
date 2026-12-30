import type { RouterConnection } from '../../connection/types';
import { stageAndApply, type UciSection } from '../../uci';
import type { UbusCall } from '../../ubus/types';
import { ActionError } from '../action-error';

/**
 * Proxy plugins (OpenClash, SSR Plus, Passwall): what the three services share. Each plugin keeps its
 * settings in uci and runs its own init and subscription scripts; the app reads and writes the main
 * settings only and leaves everything else to the plugin's LuCI pages.
 */

export type ProxyPlugin = 'openclash' | 'ssrplus' | 'passwall';
export const PROXY_PLUGINS: readonly ProxyPlugin[] = ['openclash', 'ssrplus', 'passwall'];

export interface ProxyStatus {
  plugin: ProxyPlugin;
  /** The plugin's main switch (SSR Plus: a main server is chosen). */
  enabled: boolean;
  /** Its processes are up; undefined where the process list cannot be read. */
  running?: boolean;
  /** The proxy mode (a value of `modes`); undefined when the config uses one the app does not know. */
  mode?: string;
  modes: readonly string[];
  /** The current node (SSR Plus / Passwall: its name; OpenClash: the first selector group's choice). */
  node?: string;
  /** OpenClash: the config file in use (file name under /etc/openclash/config). */
  config?: string;
  /** OpenClash: redir-host / fake-ip (with -tun / -mix variants). */
  operationMode?: string;
}

/** A node as shown in the app: never its password, key or UUID. */
export interface ProxyNode {
  /** uci section (SSR Plus / Passwall) or proxy name (OpenClash). */
  id: string;
  name: string;
  type?: string;
  host?: string;
  port?: number;
  /** Last measured delay in ms; null: the test timed out or failed. */
  delayMs?: number | null;
}

export interface ProxyGroup {
  name: string;
  /** OpenClash: Selector, URLTest, Fallback, LoadBalance… SSR Plus / Passwall: "main". */
  type: string;
  /** The selected node id. */
  now?: string;
  /** The user may pick the node (OpenClash: only Selector groups). */
  selectable: boolean;
  nodes: ProxyNode[];
}

export interface ProxyNodes {
  groups: ProxyGroup[];
  /** OpenClash: the core's controller did not answer (stopped, or curl missing). */
  unavailable?: boolean;
}

/** A live connection as the proxy core sees it (OpenClash's controller), for the site access check. */
export interface ProxyConnection {
  /** The domain the client asked for (sniffed or from DNS). */
  host: string;
  sourceIp?: string;
  destinationIp?: string;
  network?: string;
  /** The node first, then the groups that chose it ("HK 01", "Auto", "Proxy"); "DIRECT" / "REJECT" too. */
  chains: string[];
  rule?: string;
  rulePayload?: string;
  /** bytes */
  upload: number;
  download: number;
}

/** Latency per node id. */
export type Delays = Record<string, number | null>;

export interface ProxyService {
  plugin: ProxyPlugin;
  getStatus(conn: RouterConnection): Promise<ProxyStatus>;
  listNodes(conn: RouterConnection): Promise<ProxyNodes>;
  setEnabled(conn: RouterConnection, on: boolean): Promise<void>;
  setMode(conn: RouterConnection, mode: string): Promise<void>;
  selectNode(conn: RouterConnection, id: string, group?: string): Promise<void>;
  restart(conn: RouterConnection): Promise<void>;
  /** Starts the plugin's subscription update in the background; progress shows in its log. */
  updateSubscription(conn: RouterConnection): Promise<void>;
  /** The last `tail` lines of the plugin's log, oldest first. */
  getLog(conn: RouterConnection, tail?: number): Promise<string[]>;
  /** Only where the plugin offers a cheap test (OpenClash's controller). */
  testLatency?(conn: RouterConnection, group?: string): Promise<Delays>;
  /** OpenClash: config files to choose from. */
  listConfigs?(conn: RouterConnection): Promise<string[]>;
  selectConfig?(conn: RouterConnection, name: string): Promise<void>;
  /** OpenClash: the core's connections to `host` and its subdomains (design D, step 4). */
  connectionsFor?(conn: RouterConnection, host: string): Promise<ProxyConnection[]>;
}

export const LOG_LINES = 200;

export const ofType = (values: Record<string, UciSection>, type: string) =>
  Object.values(values)
    .filter((s) => s['.type'] === type)
    .sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));

export const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined;

export const portOf = (v: unknown): number | undefined => {
  const n = Number(str(v));
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
};

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function exec(
  conn: RouterConnection,
  command: string,
  params: string[],
  timeoutMs = 15_000,
): Promise<ExecResult> {
  const r = await conn.call<{ code?: number; stdout?: string; stderr?: string }>(
    'file',
    'exec',
    { command, params },
    { timeoutMs },
  );
  return { code: r.code ?? 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const SAFE_TOKEN = /^[\w./@:-]+$/;

/**
 * Runs a fixed command detached from rpcd (`sh -c "… &"`), so long plugin scripts (restarts, subscription
 * downloads) neither block nor time out the call. Only fixed tokens are accepted: nothing typed by the user
 * ever reaches the shell. `appendTo`: a log file for scripts that print their progress (SSR Plus).
 */
export async function runDetached(conn: RouterConnection, argv: string[], appendTo?: string): Promise<void> {
  const tokens = appendTo ? [...argv, appendTo] : argv;
  if (!argv.length || !tokens.every((a) => SAFE_TOKEN.test(a))) throw new Error(`unsafe command: ${argv.join(' ')}`);
  const out = appendTo ? `>>${appendTo}` : '>/dev/null';
  const r = await exec(conn, '/bin/sh', ['-c', `${argv.join(' ')} ${out} 2>&1 </dev/null &`]);
  if (r.code !== 0) throw new ActionError('proxy-command', r.stderr || `exit ${r.code}`);
}

/** The last lines of a log file; a missing file reads as an empty log. */
export async function tailLog(conn: RouterConnection, path: string, lines = LOG_LINES): Promise<string[]> {
  const n = Math.max(1, Math.min(1000, Math.floor(lines)));
  const r = await exec(conn, '/usr/bin/tail', ['-n', String(n), path]);
  if (r.code !== 0 || !r.stdout) return [];
  return r.stdout.replace(/\n$/, '').split('\n');
}

/** Command lines of the running processes (LuCI's process list), or undefined when it cannot be read. */
export async function processCommands(conn: RouterConnection): Promise<string[] | undefined> {
  try {
    const r = await conn.call<{ result?: { COMMAND?: string }[] }>('luci', 'getProcessList');
    return Array.isArray(r.result) ? r.result.map((p) => String(p.COMMAND ?? '')) : undefined;
  } catch {
    return undefined;
  }
}

export const anyMatch = (commands: string[] | undefined, pattern: RegExp): boolean | undefined =>
  commands ? commands.some((c) => pattern.test(c)) : undefined;

/**
 * Saves uci changes without the apply-and-confirm rollback: these settings only steer forwarded traffic
 * through the proxy and never the app's own path to the router, and the plugin is restarted right after,
 * which a uci rollback would not undo anyway.
 */
export async function commit(conn: RouterConnection, changes: UbusCall[]): Promise<void> {
  if (changes.length) await stageAndApply(conn, changes, { mode: 'direct' });
}

/** uci get that reads a missing config as "not installed". */
export async function readConfig(conn: RouterConnection, config: string): Promise<Record<string, UciSection>> {
  const r = await conn.call<{ values?: Record<string, UciSection> }>('uci', 'get', { config });
  return r.values ?? {};
}

export function requireMode(modes: readonly string[], mode: string) {
  if (!modes.includes(mode)) throw new ActionError('proxy-mode', `unknown mode ${mode}`);
}
