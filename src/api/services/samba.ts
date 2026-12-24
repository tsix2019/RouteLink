import type { RouterConnection } from '../connection/types';
import type { UbusCall } from '../ubus/types';
import { stageAndApply, uci, type UciSection, type UciValues } from '../uci';
import { listServices, serviceAction } from './services';
import type { Partition } from './storage';

/**
 * SMB file sharing with ksmbd (the kernel server most OpenWrt builds use) or Samba 4. Both are set up the
 * same way in uci, under their own config and section types; the init script's enabled state switches
 * the server on and off (neither config has an "enabled" option).
 */

export type SambaPackage = 'ksmbd' | 'samba4';

const LAYOUT: Record<SambaPackage, { global: string; share: string }> = {
  ksmbd: { global: 'globals', share: 'share' },
  samba4: { global: 'samba', share: 'sambashare' },
};

export interface SambaShare {
  section: string;
  name: string;
  path: string;
  readOnly: boolean;
  guest: boolean;
  /** Accounts allowed in ("valid users"); empty means every account. */
  users: string[];
}

export interface SambaState {
  package: SambaPackage;
  /** Both servers are installed: `package` is the one in use. */
  both: boolean;
  /** Starts at boot. */
  enabled: boolean;
  running: boolean;
  workgroup: string;
  description: string;
  /** The globals section, if the config has one. */
  globalSection?: string;
  shares: SambaShare[];
}

const yes = (v: unknown) => typeof v === 'string' && ['yes', '1', 'true', 'on'].includes(v.toLowerCase());
const str = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) ? v.join(' ') : '');
export const splitUsers = (v: string): string[] => v.split(/[\s,]+/).filter(Boolean);

export function parseSamba(pkg: SambaPackage, values: Record<string, UciSection>) {
  const layout = LAYOUT[pkg];
  const sections = Object.values(values).sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));
  const global = sections.find((s) => s['.type'] === layout.global);
  const shares: SambaShare[] = sections
    .filter((s) => s['.type'] === layout.share)
    .map((s) => ({
      section: s['.name'],
      name: str(s.name),
      path: str(s.path),
      readOnly: yes(s.read_only),
      guest: yes(s.guest_ok),
      users: splitUsers(str(s.users)),
    }));
  return {
    workgroup: str(global?.workgroup) || 'WORKGROUP',
    description: str(global?.description),
    globalSection: global?.['.name'],
    shares,
  };
}

export async function getSamba(conn: RouterConnection): Promise<SambaState | null> {
  const [ksmbd, samba4] = await conn.batch([
    { object: 'uci', method: 'get', params: { config: 'ksmbd' } },
    { object: 'uci', method: 'get', params: { config: 'samba4' } },
  ]);
  const config = (r: typeof ksmbd) =>
    r.ok ? ((r.data as { values?: Record<string, UciSection> }).values ?? {}) : null;
  const k = config(ksmbd);
  const s = config(samba4);
  if (!k && !s) return null;
  const services = await listServices(conn).catch(() => []);
  const service = (name: string) => services.find((x) => x.name === name);
  // Both installed: the one that starts at boot, else ksmbd.
  const pkg: SambaPackage = k && (!s || service('ksmbd')?.enabled || !service('samba4')?.enabled) ? 'ksmbd' : 'samba4';
  const svc = service(pkg);
  return {
    package: pkg,
    both: !!k && !!s,
    enabled: !!svc?.enabled,
    running: !!svc?.running,
    ...parseSamba(pkg, (pkg === 'ksmbd' ? k : s)!),
  };
}

export interface ShareInput {
  name: string;
  path: string;
  readOnly: boolean;
  guest: boolean;
  users: string;
}

export type ShareError = Partial<Record<keyof ShareInput, 'required' | 'invalid' | 'reserved' | 'taken' | 'outside'>>;

const RESERVED_NAMES = ['global', 'globals', 'homes', 'printers', 'print$', 'ipc$'];

/** `roots`: the mount points a share may live under. */
export function validateShare(
  input: ShareInput,
  roots: string[],
  shares: SambaShare[],
  existing?: SambaShare,
): ShareError {
  const errors: ShareError = {};
  const name = input.name.trim();
  if (!name) errors.name = 'required';
  else if (!/^[A-Za-z0-9_][A-Za-z0-9 _.$-]{0,79}$/.test(name) || /[ .]$/.test(name)) errors.name = 'invalid';
  else if (RESERVED_NAMES.includes(name.toLowerCase())) errors.name = 'reserved';
  else if (shares.some((s) => s.section !== existing?.section && s.name.toLowerCase() === name.toLowerCase())) {
    errors.name = 'taken';
  }
  const path = input.path.trim().replace(/\/+$/, '');
  if (!path) errors.path = 'required';
  else if (!/^(\/[A-Za-z0-9 ._-]+)+$/.test(path) || path.split('/').some((seg) => seg === '.' || seg === '..')) {
    errors.path = 'invalid';
  } else if (!roots.some((r) => path === r || path.startsWith(`${r}/`))) errors.path = 'outside';
  if (splitUsers(input.users).some((u) => !/^@?[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(u))) errors.users = 'invalid';
  return errors;
}

/** A section name from the share name: "Media Files" → "media_files". */
function sectionName(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'share';
  let section = base;
  for (let i = 2; taken.includes(section); i++) section = `${base}_${i}`;
  return section;
}

export function shareChanges(state: SambaState, input: ShareInput, existing?: SambaShare): UbusCall[] {
  const users = splitUsers(input.users);
  const values: UciValues = {
    name: input.name.trim(),
    path: input.path.trim().replace(/\/+$/, ''),
    read_only: input.readOnly ? 'yes' : 'no',
    guest_ok: input.guest ? 'yes' : 'no',
    // LuCI's defaults for new shares: files rw for owner and group, directories searchable.
    ...(existing ? {} : { create_mask: '0666', dir_mask: '0777' }),
  };
  if (users.length) values.users = users.join(',');
  if (!existing) {
    const taken = state.shares.map((s) => s.section);
    if (state.globalSection) taken.push(state.globalSection);
    return [uci.add(state.package, LAYOUT[state.package].share, values, sectionName(values.name as string, taken))];
  }
  const changes = [uci.set(state.package, existing.section, values)];
  if (!users.length && existing.users.length) changes.push(uci.delOption(state.package, existing.section, 'users'));
  return changes;
}

export const deleteShareChanges = (state: SambaState, share: SambaShare): UbusCall[] => [
  uci.del(state.package, share.section),
];

export function workgroupChanges(state: SambaState, workgroup: string): UbusCall[] {
  const values = { workgroup: workgroup.trim().toUpperCase() };
  return state.globalSection
    ? [uci.set(state.package, state.globalSection, values)]
    : [uci.add(state.package, LAYOUT[state.package].global, { ...values, interface: 'lan' })];
}

/** NetBIOS workgroup: up to 15 characters, no spaces or punctuation that Windows rejects. */
export const validWorkgroup = (v: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,14}$/.test(v.trim());

/** Read-only, guest access or the user list changed: who can read or write is different afterwards. */
export const permissionsChanged = (share: SambaShare, input: ShareInput) =>
  share.readOnly !== input.readOnly ||
  share.guest !== input.guest ||
  splitUsers(input.users).sort().join(',') !== [...share.users].sort().join(',');

/** Anyone on the network may write: guest access without read-only. */
export const openToAll = (input: Pick<ShareInput, 'guest' | 'readOnly'>) => input.guest && !input.readOnly;

/** Applies directly (shares do not touch the network) and restarts the server if it runs. */
export async function saveSamba(conn: RouterConnection, state: SambaState, changes: UbusCall[]): Promise<void> {
  if (changes.length) await stageAndApply(conn, changes, { mode: 'direct' });
  if (state.running) await serviceAction(conn, state.package, 'restart');
}

export async function setSambaEnabled(conn: RouterConnection, state: SambaState, on: boolean): Promise<void> {
  if (on) {
    await serviceAction(conn, state.package, 'enable');
    await serviceAction(conn, state.package, 'restart');
  } else {
    await serviceAction(conn, state.package, 'stop');
    await serviceAction(conn, state.package, 'disable');
  }
}

/** How clients reach a share: Windows UNC path and the smb:// URL macOS, iOS and Android file apps take. */
export function shareAddresses(host: string, name: string): { unc: string; url: string } {
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return { unc: `\\\\${host}\\${name}`, url: `smb://${h}/${encodeURIComponent(name)}` };
}

/** Shares that live on `p` (they stop working while it is unmounted). */
export const sharesOn = (shares: SambaShare[], p: Pick<Partition, 'mount'>): SambaShare[] =>
  p.mount ? shares.filter((s) => s.path === p.mount || s.path.startsWith(`${p.mount}/`)) : [];
