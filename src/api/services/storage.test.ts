import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UbusCall } from '../ubus/types';
import type { UciSection } from '../uci';
import {
  defaultTarget,
  diskOf,
  filesystemPackage,
  getStorage,
  mountChanges,
  mountPartition,
  parseStorage,
  safeRemove,
  saveMountConfig,
  shareableMounts,
  StorageError,
  unmount,
  validateTarget,
  type Disk,
} from './storage';

/** `luci.getBlockDevices` on an x86 router (firmware on sda) with a USB stick and a swap partition on sdb. */
const BLOCKS = {
  sda1: {
    dev: '/dev/sda1',
    size: 16_777_216,
    uuid: '84173db5-fa99-e35a-95c6-28613cc79ea9',
    label: 'kernel',
    version: '1.0',
    mount: '/boot',
    type: 'ext4',
  },
  sda2: {
    dev: '/dev/sda2',
    size: 109_051_904,
    uuid: 'ff313567-e9f1d2c2-1e5d3c28-63c17ea9',
    version: '4.0',
    mount: '/rom',
    type: 'squashfs',
  },
  loop0: {
    dev: '/dev/loop0',
    size: 91_095_040,
    uuid: '0b5f7ae2-2b3a-4e3a-9a3f-7b5d4bde1a62',
    label: 'rootfs_data',
    version: '1.0',
    mount: '/overlay',
    type: 'f2fs',
  },
  sdb1: {
    dev: '/dev/sdb1',
    size: 61_530_439_680,
    uuid: '5E1A-3F42',
    label: 'USB DATA',
    version: '1.0',
    mount: '/mnt/sdb1',
    type: 'exfat',
  },
  sdb2: {
    dev: '/dev/sdb2',
    size: 2_147_483_648,
    uuid: 'c0ffee00-1111-2222-3333-444455556666',
    version: '1',
    type: 'swap',
  },
  'swap:/dev/sdb2': { dev: '/dev/sdb2', type: 'swap', size: 2_147_483_648 },
};
const MOUNTS = [
  { device: '/dev/root', mount: '/rom', size: 4_194_304, avail: 0, free: 0 },
  { device: '/dev/loop0', mount: '/overlay', size: 90_000_000, avail: 80_000_000, free: 81_000_000 },
  { device: '/dev/sda1', mount: '/boot', size: 16_000_000, avail: 10_000_000, free: 11_000_000 },
  { device: '/dev/sdb1', mount: '/mnt/sdb1', size: 61_000_000_000, avail: 40_000_000_000, free: 41_000_000_000 },
];
const FSTAB: Record<string, UciSection> = {
  cfg01: {
    '.name': 'cfg01',
    '.type': 'global',
    '.index': 0,
    anon_swap: '0',
    anon_mount: '0',
    auto_swap: '1',
    auto_mount: '1',
  },
  cfg02: { '.name': 'cfg02', '.type': 'mount', '.index': 1, target: '/mnt/sdb1', uuid: '5e1a-3f42', enabled: '1' },
};

const disks = () => parseStorage(BLOCKS, MOUNTS, FSTAB);

describe('diskOf', () => {
  it.each([
    ['sda1', 'sda'],
    ['sdb12', 'sdb'],
    ['vda1', 'vda'],
    ['mmcblk0p1', 'mmcblk0'],
    ['nvme0n1p2', 'nvme0n1'],
    ['sdc', 'sdc'],
  ])('%s → %s', (name, disk) => expect(diskOf(name)).toBe(disk));
});

describe('parseStorage', () => {
  it('groups partitions by disk, data disks first, with usage and the matching fstab entry', () => {
    const [usb, system] = disks();
    expect(usb).toMatchObject({ name: 'sdb', system: false, size: 61_530_439_680 + 2_147_483_648 });
    expect(usb.partitions[0]).toEqual({
      dev: '/dev/sdb1',
      name: 'sdb1',
      disk: 'sdb',
      size: 61_530_439_680,
      fstype: 'exfat',
      label: 'USB DATA',
      uuid: '5E1A-3F42',
      mount: '/mnt/sdb1',
      total: 61_000_000_000,
      avail: 40_000_000_000,
      used: 20_000_000_000,
      system: false,
      swap: false,
      // UUIDs match whatever their case.
      fstab: { section: 'cfg02', target: '/mnt/sdb1', enabled: true },
    });
    expect(usb.partitions[1]).toMatchObject({ name: 'sdb2', fstype: 'swap', swap: true });
    expect(usb.partitions[1].mount).toBeUndefined();
    expect(system).toMatchObject({ name: 'sda', system: true });
    expect(system.partitions.map((p) => [p.name, p.mount, p.system])).toEqual([
      ['sda1', '/boot', true],
      ['sda2', '/rom', true],
    ]);
  });

  it('hides flash, loop and virtual devices', () => {
    const names = disks().flatMap((d) => d.partitions.map((p) => p.name));
    expect(names).not.toContain('loop0');
    expect(parseStorage({ ubiblock0_1: { dev: '/dev/ubiblock0_1', size: 1, type: 'squashfs' } }, [], {})).toEqual([]);
  });

  it('matches fstab by label or device when there is no UUID entry', () => {
    const fstab: Record<string, UciSection> = {
      a: { '.name': 'a', '.type': 'mount', label: 'USB DATA', target: '/mnt/usb', enabled: '0' },
    };
    expect(parseStorage(BLOCKS, MOUNTS, fstab)[0].partitions[0].fstab).toEqual({
      section: 'a',
      target: '/mnt/usb',
      enabled: false,
    });
    const byDev: Record<string, UciSection> = { b: { '.name': 'b', '.type': 'mount', device: '/dev/sdb1' } };
    // No "enabled" option: block-mount treats the entry as enabled.
    expect(parseStorage(BLOCKS, MOUNTS, byDev)[0].partitions[0].fstab).toEqual({ section: 'b', enabled: true });
  });

  it('treats a partition that is not mounted as idle', () => {
    const [usb] = parseStorage(BLOCKS, MOUNTS.slice(0, 3), {});
    expect(usb.partitions[0]).toMatchObject({ mount: '/mnt/sdb1' });
    const { mount: _m, ...unmounted } = BLOCKS.sdb1;
    const [idle] = parseStorage({ sdb1: unmounted }, [], {});
    expect(idle.partitions[0].mount).toBeUndefined();
    expect(idle.partitions[0].used).toBeUndefined();
    expect(defaultTarget(idle.partitions[0])).toBe('/mnt/sdb1');
  });

  it('lists the partitions a share can use', () => {
    expect(shareableMounts(disks()).map((p) => p.mount)).toEqual(['/mnt/sdb1']);
  });
});

describe('validateTarget', () => {
  const all = disks();
  const usb = all[0].partitions[0];
  it.each([
    ['/mnt/usb', null],
    ['/mnt/usb/', null],
    ['/opt', null],
    ['mnt/usb', 'invalid'],
    ['/mnt/my disk', 'invalid'],
    ['/mnt/../etc', 'invalid'],
    ['/', 'reserved'],
    ['/mnt', 'reserved'],
    ['/etc', 'reserved'],
    ['/overlay/upper', 'reserved'],
    ['/tmp', 'reserved'],
    ['/boot', 'reserved'],
  ])('%s → %s', (target, error) => expect(validateTarget(target, usb, all)).toBe(error));

  it('refuses a place another partition uses', () => {
    const swap = all[0].partitions[1];
    expect(validateTarget('/mnt/sdb1', swap, all)).toBe('taken');
    expect(validateTarget('/mnt/sdb1', usb, all)).toBeNull();
  });
});

describe('mountChanges', () => {
  const [usb] = disks();
  it('updates the existing fstab entry', () => {
    expect(mountChanges(usb.partitions[0], '/mnt/data/', false)).toEqual([
      {
        object: 'uci',
        method: 'set',
        params: { config: 'fstab', section: 'cfg02', values: { target: '/mnt/data', enabled: '0' } },
      },
    ]);
  });

  it('adds an entry by UUID, or by device without one', () => {
    const p = parseStorage(BLOCKS, MOUNTS, {})[0].partitions[0];
    expect(mountChanges(p, '/mnt/sdb1', true)).toEqual([
      {
        object: 'uci',
        method: 'add',
        params: { config: 'fstab', type: 'mount', values: { target: '/mnt/sdb1', enabled: '1', uuid: '5E1A-3F42' } },
      },
    ]);
    const { uuid: _u, ...noUuid } = BLOCKS.sdb1;
    const q = parseStorage({ sdb1: noUuid }, [], {})[0].partitions[0];
    expect(mountChanges(q, '/mnt/x', true)[0].params).toMatchObject({ values: { device: '/dev/sdb1' } });
  });
});

/** A router whose state follows the uci and exec calls made against it. */
function router(
  opts: {
    fstab?: Record<string, UciSection> | null;
    mountWorks?: boolean;
    umount?: { code: number; stderr?: string };
  } = {},
) {
  let fstab: Record<string, UciSection> | null = opts.fstab === undefined ? { ...FSTAB } : opts.fstab;
  let mounted = false;
  const { mount: _m, ...idle } = BLOCKS.sdb1;
  const conn = new FixtureConnection('openwrt-24.10.8')
    .override('luci.getBlockDevices', () => ok({ sdb1: mounted ? BLOCKS.sdb1 : idle }))
    .override('luci.getMountPoints', () => ok({ result: mounted ? [MOUNTS[3]] : [] }))
    .override('uci.get', () => (fstab ? ok({ values: fstab }) : fail('NOT_FOUND')))
    .override('luci.setBlockDetect', () => {
      fstab = { cfg01: FSTAB.cfg01 };
      return ok({ result: true });
    })
    .override('uci.set', (c: UbusCall) => {
      const p = c.params as { section: string; values: Record<string, string> };
      fstab = { ...fstab, [p.section]: { ...fstab![p.section], ...p.values } };
      return ok({});
    })
    .override('uci.add', (c: UbusCall) => {
      const p = c.params as { values: Record<string, string> };
      fstab = { ...fstab, cfg09: { '.name': 'cfg09', '.type': 'mount', ...p.values } };
      return ok({ section: 'cfg09' });
    })
    .override('uci.apply', ok({}))
    .override('file.exec', (c: UbusCall) => {
      const p = c.params as { command: string; params: string[] };
      if (p.command === '/sbin/block') {
        const entry = Object.values(fstab ?? {}).find((s) => s['.type'] === 'mount' && s.enabled === '1');
        mounted = !!entry && opts.mountWorks !== false;
        return ok({ code: 0, stderr: mounted ? '' : 'block: mounting /dev/sdb1 (exfat) failed (No such device)' });
      }
      return ok(opts.umount ?? { code: 0 });
    });
  return { conn, fstab: () => fstab, mounted: () => mounted };
}
const sequence = (conn: FixtureConnection) =>
  conn.calls.map((c) =>
    c.object === 'file' ? `exec ${(c.params as { command: string }).command}` : `${c.object}.${c.method}`,
  );

describe('getStorage', () => {
  it('reports a router without /etc/config/fstab', async () => {
    const { conn } = router({ fstab: null });
    await expect(getStorage(conn)).resolves.toMatchObject({ fstabMissing: true, disks: [{ name: 'sdb' }] });
  });
});

describe('mountPartition', () => {
  it('saves the entry, runs block mount and keeps auto-mount', async () => {
    const r = router();
    await mountPartition(r.conn, '/dev/sdb1', '/mnt/usb', true);
    expect(r.mounted()).toBe(true);
    expect(r.fstab()!.cfg02).toMatchObject({ target: '/mnt/usb', enabled: '1' });
    expect(sequence(r.conn).filter((s) => !s.startsWith('luci') && s !== 'uci.get')).toEqual([
      'uci.set',
      'uci.apply',
      'exec /sbin/block',
    ]);
  });

  it('mounts once without auto-mount: the entry is switched off again', async () => {
    const r = router();
    await mountPartition(r.conn, '/dev/sdb1', '/mnt/sdb1', false);
    expect(r.mounted()).toBe(true);
    expect(r.fstab()!.cfg02.enabled).toBe('0');
  });

  it('creates fstab with block detect first', async () => {
    const r = router({ fstab: null });
    await mountPartition(r.conn, '/dev/sdb1', '/mnt/sdb1', true);
    expect(sequence(r.conn)).toContain('luci.setBlockDetect');
    expect(r.fstab()!.cfg09).toMatchObject({ uuid: '5E1A-3F42', target: '/mnt/sdb1', enabled: '1' });
  });

  it('reports a filesystem the kernel cannot mount', async () => {
    const r = router({ mountWorks: false });
    await expect(mountPartition(r.conn, '/dev/sdb1', '/mnt/sdb1', true)).rejects.toMatchObject({
      code: 'mount-failed',
      detail: expect.stringContaining('No such device'),
    });
    expect(filesystemPackage('exfat')).toBe('kmod-fs-exfat');
    expect(filesystemPackage('ntfs')).toBe('kmod-fs-ntfs3');
  });

  it('saves the settings alone', async () => {
    const r = router();
    await saveMountConfig(r.conn, '/dev/sdb1', '/mnt/usb', false);
    expect(r.mounted()).toBe(false);
    expect(r.fstab()!.cfg02).toMatchObject({ target: '/mnt/usb', enabled: '0' });
  });
});

describe('unmount and safe removal', () => {
  const [usb, system] = disks();

  it('unmounts with /bin/umount', async () => {
    const r = router();
    await unmount(r.conn, usb.partitions[0]);
    expect(r.conn.calls.at(-1)?.params).toEqual({ command: '/bin/umount', params: ['/mnt/sdb1'] });
  });

  it('reports a busy filesystem', async () => {
    const r = router({ umount: { code: 1, stderr: "umount: can't unmount /mnt/sdb1: Resource busy" } });
    const e = await unmount(r.conn, usb.partitions[0]).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(StorageError);
    expect(e).toMatchObject({ code: 'busy' });
  });

  it('never touches the system disk or active swap', async () => {
    const r = router();
    await expect(unmount(r.conn, system.partitions[0])).rejects.toMatchObject({ code: 'system' });
    await expect(safeRemove(r.conn, system)).rejects.toMatchObject({ code: 'system' });
    await expect(safeRemove(r.conn, usb)).rejects.toMatchObject({ code: 'swap' });
    expect(r.conn.calls).toEqual([]);
  });

  it('unmounts the deepest mount first', async () => {
    const r = router();
    const disk: Disk = {
      name: 'sdc',
      size: 2,
      system: false,
      partitions: [
        { ...usb.partitions[0], dev: '/dev/sdc1', mount: '/mnt/a' },
        { ...usb.partitions[0], dev: '/dev/sdc2', mount: '/mnt/a/b' },
        { ...usb.partitions[0], dev: '/dev/sdc3', mount: undefined },
      ],
    };
    await safeRemove(r.conn, disk);
    expect(r.conn.calls.map((c) => (c.params as { params: string[] }).params[0])).toEqual(['/mnt/a/b', '/mnt/a']);
  });
});
