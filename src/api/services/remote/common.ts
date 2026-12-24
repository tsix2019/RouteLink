import type { RouterConnection } from '../../connection/types';
import { ActionError } from '../action-error';
import { anyMatch, exec, processCommands, type ExecResult } from '../proxy/types';
import { listServices } from '../services';

/**
 * Shared by the remote-access services (Tailscale, ZeroTier). Commands run through rpcd's `file exec` with
 * an argv array: nothing passes through a shell, and every argument built from user input is validated
 * before it gets here.
 */

export { exec, type ExecResult };

export interface DaemonState {
  /** Started at boot (the init script is enabled); undefined where the router can't tell. */
  autostart?: boolean;
  /** The daemon is up; undefined where neither rc nor the process list can be read. */
  running?: boolean;
}

/** Boot and run state of an init service: rc's view, else (23.05) the process list for the running part. */
export async function daemonState(conn: RouterConnection, service: string, process: RegExp): Promise<DaemonState> {
  const list = await listServices(conn).catch(() => undefined);
  const svc = list?.find((s) => s.name === service);
  const running = svc?.running ?? anyMatch(await processCommands(conn), process);
  return {
    ...(svc ? { autostart: svc.enabled } : {}),
    ...(running !== undefined ? { running } : {}),
  };
}

/** Runs a command and turns a non-zero exit into a user-facing error. */
export async function run(conn: RouterConnection, command: string, params: string[], timeoutMs?: number) {
  const r = await exec(conn, command, params, timeoutMs);
  if (r.code !== 0) throw new ActionError('remote-command', (r.stderr || r.stdout).trim() || `exit ${r.code}`);
  return r;
}

/** Parses a command's JSON output; undefined when it printed something else. */
export function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}
