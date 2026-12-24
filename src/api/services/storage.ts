import type { RouterConnection } from '../connection/types';
import { UbusError } from '../ubus/errors';
import type { UbusCall } from '../ubus/types';
import { stageAndApply, uci, type UciSection, type UciValues } from '../uci';

/**
 * USB / SATA disks through block-mount, the way LuCI's mount points page works: `luci.getBlockDevices`
 * (`block info`), `luci.getMountPoints` (/proc/mounts with statvfs), uci `fstab`, `/sbin/block mount` and
 * `/bin/umount` (ACL luci-mod-system-mounts). Formatting is deliberately left to LuCI or a terminal.
 */

export interface FstabEntry {
  section: string;
  target?: string;
  enabled: boolean;
}

export interface Partition {
  /** "/dev/sda1" */
  dev: string;
  /** "sda1" */
  name: string;
  /** The whole disk: "sda", "mmcblk0", "nvme0n1". */
  disk: string;
  size: number;
  fstype?: string;
  label?: string;
  uuid?: string;
  /** Where it is mounted now. */
  mount?: string;
  /** Filesystem totals while mounted (bytes). */
  total?: number;
  used?: number;
  avail?: number;
  /** Holds the firmware, the overlay or the boot files: never unmounted from here. */
  system: boolean;
  /** Active swap space (cannot be switched off from the app). */
  swap: boolean;
  /** The fstab mount section for it, matched by UUID, label or device. */
  fstab?: FstabEntry;
}

export interface Disk {
  name: string;
  /** Sum of its partitions (block info lists filesystems, not whole disks). */
  size: number;
  partitions: Partition[];
  /** Holds a system partition: no safe removal. */
  system: boolean;
}

export interface StorageState {
  disks: Disk[];
  /** /etc/config/fstab is missing; it is generated with `block detect` before the first change. */
  fstabMissing: boolean;
}

type RawBlock = Record<
  string,
  { dev?: string; size?: number; uuid?: string; label?: string; type?: string; mount?: string; version?: string }
>;
type RawMount = { device: string; mount: string; size: number; avail: number; free: number };

/** Mount points of the running system: the firmware never lets these go. */
const SYSTEM_MOUNTS = ['/', '/rom', '/overlay', '/boot', '/boot/efi'];
/** Flash and virtual devices: not storage a user plugs in. */
const HIDDEN_DEVICES = /^(mtdblock|ubiblock|ubi|loop|zram|ram|fd|sr)\d/;

/** "sda1" → "sda", "mmcblk0p1" → "mmcblk0", "nvme0n1p2" → "nvme0n1". */
export function diskOf(name: string): string {
  const p = /^((?:mmcblk|nvme\d+n|nbd|md)\d+)p\d+$/.exec(name);
  if (p) return p[1];
  const s = /^([a-z]+)\d+$/.exec(name);
  return s ? s[1] : name;
}

const lc = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : undefined);

function findFstab(fstab: Record<string, UciSection>, p: { dev: string; uuid?: string; label?: string }) {
  const mounts = Object.values(fstab)
    .filter((s) => s['.type'] === 'mount')
    .sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));
  return (
    (p.uuid && mounts.find((s) => lc(s.uuid) === p.uuid!.toLowerCase())) ||
    (p.label && mounts.find((s) => s.label === p.label)) ||
    mounts.find((s) => s.device === p.dev)
  );
}

/** Mount points come back with octal escapes for spaces and the like; LuCI's rpcd already decodes them. */
export function parseStorage(blocks: RawBlock, mounts: RawMount[], fstab: Record<string, UciSection>): Disk[] {
  const swaps = new Set(
    Object.entries(blocks)
      .filter(([key]) => key.startsWith('swap:'))
      .map(([, b]) => b.dev),
  );
  const partitions: Partition[] = [];
  for (const [key, b] of Object.entries(blocks)) {
    if (key.startsWith('swap:') || !b.dev) continue;
    const name = b.dev.replace(/^\/dev\//, '');
    if (HIDDEN_DEVICES.test(name)) continue;
    const m = mounts.find((x) => x.device === b.dev) ?? (b.mount ? mounts.find((x) => x.mount === b.mount) : undefined);
    const mount = m?.mount ?? b.mount;
    const p: Partition = {
      dev: b.dev,
      name,
      disk: diskOf(name),
      size: Number(b.size) || 0,
      system: !!mount && SYSTEM_MOUNTS.includes(mount),
      swap: b.type === 'swap' && swaps.has(b.dev),
    };
    if (b.type) p.fstype = b.type;
    if (b.label) p.label = b.label;
    if (b.uuid) p.uuid = b.uuid;
    if (mount) p.mount = mount;
    if (m) {
      p.total = m.size;
      p.avail = m.avail;
      p.used = Math.max(0, m.size - m.free);
    }
    const f = findFstab(fstab, p);
    if (f) {
      p.fstab = { section: f['.name'], enabled: f.enabled !== '0' };
      if (typeof f.target === 'string') p.fstab.target = f.target;
    }
    partitions.push(p);
  }
  const disks = new Map<string, Disk>();
  for (const p of partitions.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
    const d = disks.get(p.disk) ?? { name: p.disk, size: 0, partitions: [], system: false };
    d.partitions.push(p);
    d.size += p.size;
    d.system ||= p.system;
    disks.set(p.disk, d);
  }
  // Removable data disks first, the system disk (x86, Raspberry Pi) last.
  return [...disks.values()].sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name));
}

export async function getStorage(conn: RouterConnection): Promise<StorageState> {
  const [blocks, mounts, fstab] = await conn.batch([
    { object: 'luci', method: 'getBlockDevices' },
    { object: 'luci', method: 'getMountPoints' },
    { object: 'uci', method: 'get', params: { config: 'fstab' } },
  ]);
  if (!blocks.ok) throw blocks.error;
  const missing = !fstab.ok && fstab.error instanceof UbusError && fstab.error.code === 'NOT_FOUND';
  if (!fstab.ok && !missing) throw fstab.error;
  const values = fstab.ok ? ((fstab.data as { values?: Record<string, UciSection> }).values ?? {}) : {};
  const mountList = mounts.ok ? ((mounts.data as { result?: RawMount[] }).result ?? []) : [];
  return { disks: parseStorage(blocks.data as RawBlock, mountList, values), fstabMissing: missing };
}

export const defaultTarget = (p: Partition) => p.fstab?.target ?? `/mnt/${p.name}`;

/** Places a disk must not be mounted over. */
const RESERVED = ['/bin', '/dev', '/etc', '/lib', '/lib64', '/overlay', '/proc', '/rom', '/root', '/sbin', '/sys'];
const RESERVED_EXACT = ['/', '/tmp', '/usr', '/var', '/www', '/boot', '/mnt', '/media'];

export type TargetError = 'invalid' | 'reserved' | 'taken';

export function validateTarget(target: string, p: Partition, disks: Disk[]): TargetError | null {
  const t = target.trim().replace(/\/+$/, '');
  if (!t && target.trim().startsWith('/')) return 'reserved';
  if (!/^(\/[A-Za-z0-9._-]+)+$/.test(t) || t.split('/').some((seg) => seg === '.' || seg === '..')) return 'invalid';
  if (RESERVED_EXACT.includes(t) || RESERVED.some((r) => t === r || t.startsWith(`${r}/`))) return 'reserved';
  const others = disks.flatMap((d) => d.partitions).filter((x) => x.dev !== p.dev);
  if (others.some((x) => x.mount === t || (x.fstab?.enabled && x.fstab.target === t))) return 'taken';
  return null;
}

/** The fstab mount section for `p`: where it goes and whether block-mount mounts it at boot and on hotplug. */
export function mountChanges(p: Partition, target: string, autoMount: boolean): UbusCall[] {
  const values: UciValues = { target: target.trim().replace(/\/+$/, ''), enabled: autoMount ? '1' : '0' };
  if (p.fstab) return [uci.set('fstab', p.fstab.section, values)];
  // block-mount matches by UUID first; devices without one (rare) by name.
  if (p.uuid) values.uuid = p.uuid;
  else values.device = p.dev;
  return [uci.add('fstab', 'mount', values)];
}

export type StorageErrorCode = 'busy' | 'not-mounted' | 'mount-failed' | 'swap' | 'system' | 'failed';

export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    readonly detail = '',
  ) {
    super(detail || code);
    this.name = 'StorageError';
  }
}

/** Kernel module packages for the common filesystems (what LuCI's mount page tells people to install). */
const FS_PACKAGES: Record<string, string> = {
  ext2: 'kmod-fs-ext4',
  ext3: 'kmod-fs-ext4',
  ext4: 'kmod-fs-ext4',
  vfat: 'kmod-fs-vfat',
  exfat: 'kmod-fs-exfat',
  ntfs: 'kmod-fs-ntfs3',
  ntfs3: 'kmod-fs-ntfs3',
  btrfs: 'kmod-fs-btrfs',
  f2fs: 'kmod-fs-f2fs',
  xfs: 'kmod-fs-xfs',
  hfsplus: 'kmod-fs-hfsplus',
};
export const filesystemPackage = (fstype?: string): string | undefined => (fstype ? FS_PACKAGES[fstype] : undefined);

type Exec = { code?: number; stdout?: string; stderr?: string };
const exec = (conn: RouterConnection, command: string, params: string[]) =>
  conn.call<Exec>('file', 'exec', { command, params }, { timeoutMs: 60_000 });

async function saveFstab(conn: RouterConnection, changes: UbusCall[]): Promise<void> {
  // fstab does not touch the network: applied directly.
  if (changes.length) await stageAndApply(conn, changes, { mode: 'direct' });
}

/** Fresh state; a router without /etc/config/fstab gets one from `block detect` first (as LuCI does). */
async function readyState(conn: RouterConnection): Promise<StorageState> {
  let state = await getStorage(conn);
  if (state.fstabMissing) {
    await conn.call('luci', 'setBlockDetect');
    state = await getStorage(conn);
  }
  return state;
}
const findPartition = (state: StorageState, dev: string) =>
  state.disks.flatMap((d) => d.partitions).find((p) => p.dev === dev);

/** Saves where `dev` mounts and whether it mounts at boot; does not mount or unmount anything. */
export async function saveMountConfig(
  conn: RouterConnection,
  dev: string,
  target: string,
  autoMount: boolean,
): Promise<void> {
  const p = findPartition(await readyState(conn), dev);
  if (!p) throw new StorageError('failed', dev);
  await saveFstab(conn, mountChanges(p, target, autoMount));
}

/**
 * Mounts `dev` at `target` now with `block mount`, which only mounts enabled fstab entries: without
 * auto-mount the entry is enabled for the mount and switched off again afterwards.
 */
export async function mountPartition(
  conn: RouterConnection,
  dev: string,
  target: string,
  autoMount: boolean,
): Promise<void> {
  const before = findPartition(await readyState(conn), dev);
  if (!before) throw new StorageError('failed', dev);
  if (before.system) throw new StorageError('system');
  await saveFstab(conn, mountChanges(before, target, true));
  const r = await exec(conn, '/sbin/block', ['mount']);
  const after = findPartition(await getStorage(conn), dev);
  if (!autoMount && after) await saveFstab(conn, mountChanges(after, target, false));
  if (!after?.mount) throw new StorageError('mount-failed', r.stderr?.trim() ?? '');
}

/** Unmounts one mount point. Busy filesystems are left mounted (no lazy unmount: the disk is not safe then). */
export async function unmount(conn: RouterConnection, p: Partition): Promise<void> {
  if (p.system) throw new StorageError('system');
  if (!p.mount) throw new StorageError('not-mounted');
  const r = await exec(conn, '/bin/umount', [p.mount]);
  if (r.code) {
    const detail = (r.stderr ?? '').trim();
    throw new StorageError(/busy/i.test(detail) ? 'busy' : 'failed', detail);
  }
}

/** Everything mounted from `disk`, deepest mount first, so the disk can be pulled out. */
export async function safeRemove(conn: RouterConnection, disk: Disk): Promise<void> {
  if (disk.system) throw new StorageError('system');
  if (disk.partitions.some((p) => p.swap)) throw new StorageError('swap');
  const mounted = disk.partitions
    .filter((p) => p.mount)
    .sort((a, b) => (b.mount ?? '').length - (a.mount ?? '').length);
  for (const p of mounted) await unmount(conn, p);
}

/** Partitions a share can live on: mounted, not the system, not swap. */
export const shareableMounts = (disks: Disk[]): Partition[] =>
  disks.flatMap((d) => d.partitions).filter((p) => p.mount && !p.system && !p.swap);
