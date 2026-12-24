import type { UciSection } from '../../uci';
import type { DemoState } from './state';

/**
 * Storage on the demo router (an OpenWrt One): a 64 GB USB stick mounted at /mnt/sda1 and shared with
 * ksmbd, and an NVMe drive in the M.2 slot that nothing mounts yet. block-mount, ksmbd and their LuCI apps
 * are installed.
 */

type Exec = (s: DemoState, args: string[], now: number) => { code: number; stdout?: string; stderr?: string };

const section = (name: string, type: string, values: Record<string, string>, anonymous = false) =>
  ({ '.name': name, '.type': type, '.anonymous': anonymous, ...values }) as UciSection;

interface DemoDisk {
  dev: string;
  size: number;
  uuid: string;
  label?: string;
  type: string;
  version: string;
  /** Bytes in use once mounted. */
  used: number;
}

const DISKS: DemoDisk[] = [
  {
    dev: '/dev/sda1',
    size: 61_530_439_680,
    uuid: '5E1A-3F42',
    label: 'RL-USB',
    type: 'exfat',
    version: '1.0',
    used: 18_214_502_400,
  },
  {
    dev: '/dev/nvme0n1p1',
    size: 256_058_310_656,
    uuid: '8c2a4f10-6d1e-4b7a-9c35-0e7f2b9d4a61',
    label: 'nas',
    type: 'ext4',
    version: '1.0',
    used: 4_120_000_000,
  },
];
/** The firmware's own volumes: block info lists them, the storage page hides them. */
const SYSTEM_BLOCKS = {
  ubiblock0_1: { dev: '/dev/ubiblock0_1', size: 8_650_752, type: 'squashfs', version: '4.0', mount: '/rom' },
  ubi0_2: {
    dev: '/dev/ubi0_2',
    size: 229_249_024,
    uuid: '3c1b9e2e-0f1a-4d6a-8f0e-0a5b2c7d9e10',
    type: 'ubifs',
    version: 'w5/r0',
    mount: '/overlay',
  },
};

export interface DemoStorage {
  /** device → mount point */
  mounted: Record<string, string>;
}

export const createDemoStorage = (): DemoStorage => ({ mounted: { '/dev/sda1': '/mnt/sda1' } });

export const STORAGE_FILES: Record<string, number> = { '/sbin/block': 64_212, '/etc/init.d/ksmbd': 3_906 };

export const STORAGE_SERVICES: Record<string, { enabled: boolean; running: boolean; start?: number }> = {
  fstab: { enabled: true, running: false, start: 11 },
  ksmbd: { enabled: true, running: true, start: 99 },
};

export const createStorageUci = (): Record<string, Record<string, UciSection>> => ({
  fstab: {
    cfg01f15d: section(
      'cfg01f15d',
      'global',
      { anon_swap: '0', anon_mount: '0', auto_swap: '1', auto_mount: '1', delay_root: '5', check_fs: '0' },
      true,
    ),
    cfg02f15d: section('cfg02f15d', 'mount', { target: '/mnt/sda1', uuid: '5E1A-3F42', enabled: '1' }, true),
  },
  ksmbd: {
    cfg01a1b2: section(
      'cfg01a1b2',
      'globals',
      { workgroup: 'WORKGROUP', description: 'RouteLink Demo', interface: 'lan' },
      true,
    ),
    usb: section('usb', 'share', {
      name: 'usb',
      path: '/mnt/sda1',
      read_only: 'no',
      guest_ok: 'no',
      users: 'alex',
      create_mask: '0666',
      dir_mask: '0777',
    }),
  },
});

const mountOf = (s: DemoState, dev: string): string | undefined => s.storage.mounted[dev];

function blockDevices(s: DemoState) {
  const out: Record<string, Record<string, unknown>> = { ...SYSTEM_BLOCKS };
  for (const d of DISKS) {
    const mount = mountOf(s, d.dev);
    out[d.dev.slice(5)] = {
      dev: d.dev,
      size: d.size,
      uuid: d.uuid,
      ...(d.label ? { label: d.label } : {}),
      version: d.version,
      ...(mount ? { mount } : {}),
      type: d.type,
    };
  }
  return out;
}

function mountPoints(s: DemoState) {
  const result = [
    { device: '/dev/root', mount: '/rom', size: 8_650_752, avail: 0, free: 0 },
    { device: 'tmpfs', mount: '/tmp', size: 524_288_000, avail: 521_666_560, free: 521_666_560 },
    { device: '/dev/ubi0_2', mount: '/overlay', size: 229_113_856, avail: 180_355_072, free: 185_597_952 },
    { device: 'overlayfs:/overlay', mount: '/', size: 229_113_856, avail: 180_355_072, free: 185_597_952 },
  ];
  for (const d of DISKS) {
    const mount = mountOf(s, d.dev);
    // ext4 keeps 5 % for root: free is a little more than what users may take.
    if (mount) {
      const free = d.size - d.used;
      result.push({ device: d.dev, mount, size: d.size, avail: d.type === 'ext4' ? free - d.size / 20 : free, free });
    }
  }
  return { result };
}

/** `block detect`: one disabled entry per filesystem, like a fresh /etc/config/fstab. */
function blockDetect(s: DemoState) {
  s.uci.fstab = {
    cfg01f15d: createStorageUci().fstab.cfg01f15d,
    ...Object.fromEntries(
      DISKS.map((d, i) => {
        const name = `cfg0${i + 2}f15d`;
        return [name, section(name, 'mount', { target: `/mnt/${d.dev.slice(5)}`, uuid: d.uuid, enabled: '0' }, true)];
      }),
    ),
  };
  return { result: true };
}

const blockMount: Exec = (s, args) => {
  if (args[0] !== 'mount') return { code: 1, stderr: 'unsupported' };
  const used = new Set(Object.values(s.storage.mounted));
  for (const entry of Object.values(s.uci.fstab ?? {})) {
    if (entry['.type'] !== 'mount' || entry.enabled === '0' || typeof entry.target !== 'string') continue;
    const disk = DISKS.find(
      (d) =>
        (typeof entry.uuid === 'string' && entry.uuid.toLowerCase() === d.uuid.toLowerCase()) ||
        (entry.label !== undefined && entry.label === d.label) ||
        entry.device === d.dev,
    );
    if (!disk || mountOf(s, disk.dev) || used.has(entry.target)) continue;
    s.storage.mounted[disk.dev] = entry.target;
    used.add(entry.target);
  }
  return { code: 0 };
};

const umount: Exec = (s, args) => {
  const target = args[args.length - 1];
  const dev = Object.keys(s.storage.mounted).find((d) => s.storage.mounted[d] === target || d === target);
  if (!dev) return { code: 1, stderr: `umount: can't unmount ${target}: Invalid argument` };
  delete s.storage.mounted[dev];
  return { code: 0 };
};

export const storageCommands: Record<string, Exec> = { '/sbin/block': blockMount, '/bin/umount': umount };

export const storageHandlers: Record<string, (s: DemoState, p: Record<string, unknown>, now: number) => unknown> = {
  'luci.getBlockDevices': (s) => blockDevices(s),
  'luci.getMountPoints': (s) => mountPoints(s),
  'luci.setBlockDetect': (s) => blockDetect(s),
};
