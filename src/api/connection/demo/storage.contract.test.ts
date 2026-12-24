/**
 * Contract for storage and file sharing: the demo router must serve every call the storage screens make.
 * Add each new service function here.
 */
import { detectCapabilities } from '../../capabilities';
import {
  deleteShareChanges,
  getSamba,
  saveSamba,
  setSambaEnabled,
  shareChanges,
  workgroupChanges,
} from '../../services/samba';
import { getStorage, mountPartition, safeRemove, saveMountConfig, unmount } from '../../services/storage';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const demo = () => new DemoConnection(2026, () => NOW, 0);

describe('demo storage', () => {
  it('offers disks and sharing', async () => {
    const caps = await detectCapabilities(demo());
    expect(caps['storage.disks']).toEqual({ status: 'ok' });
    expect(caps['storage.samba']).toEqual({ status: 'ok' });
  });

  it('has a mounted USB stick and an idle NVMe drive, without the firmware volumes', async () => {
    const { disks, fstabMissing } = await getStorage(demo());
    expect(fstabMissing).toBe(false);
    expect(disks.map((d) => d.name)).toEqual(['nvme0n1', 'sda']);
    const [nvme, usb] = disks;
    expect(usb.partitions[0]).toMatchObject({
      dev: '/dev/sda1',
      fstype: 'exfat',
      label: 'RL-USB',
      mount: '/mnt/sda1',
      fstab: { enabled: true, target: '/mnt/sda1' },
    });
    expect(usb.partitions[0].used).toBeGreaterThan(0);
    expect(nvme.partitions[0].mount).toBeUndefined();
    expect(nvme.partitions[0].fstab).toBeUndefined();
  });

  it('mounts, unmounts and safely removes', async () => {
    const conn = demo();
    await mountPartition(conn, '/dev/nvme0n1p1', '/mnt/nas', true);
    let [nvme, usb] = (await getStorage(conn)).disks;
    expect(nvme.partitions[0]).toMatchObject({ mount: '/mnt/nas', fstab: { enabled: true, target: '/mnt/nas' } });

    await unmount(conn, nvme.partitions[0]);
    await saveMountConfig(conn, '/dev/nvme0n1p1', '/mnt/nas', false);
    // Mounting once leaves auto-mount off.
    await mountPartition(conn, '/dev/nvme0n1p1', '/mnt/nas', false);
    [nvme, usb] = (await getStorage(conn)).disks;
    expect(nvme.partitions[0]).toMatchObject({ mount: '/mnt/nas', fstab: { enabled: false } });

    await safeRemove(conn, usb);
    [, usb] = (await getStorage(conn)).disks;
    expect(usb.partitions[0].mount).toBeUndefined();
  });

  it('regenerates fstab like block detect', async () => {
    const conn = demo();
    await conn.call('luci', 'setBlockDetect');
    const { disks } = await getStorage(conn);
    expect(disks.map((d) => d.partitions[0].fstab?.enabled)).toEqual([false, false]);
  });

  it('serves ksmbd with one share', async () => {
    const conn = demo();
    const samba = (await getSamba(conn))!;
    expect(samba).toMatchObject({ package: 'ksmbd', enabled: true, running: true, workgroup: 'WORKGROUP' });
    expect(samba.shares).toEqual([
      { section: 'usb', name: 'usb', path: '/mnt/sda1', readOnly: false, guest: false, users: ['alex'] },
    ]);

    await saveSamba(conn, samba, [
      ...shareChanges(samba, { name: 'Media', path: '/mnt/sda1/media', readOnly: true, guest: true, users: '' }),
      ...workgroupChanges(samba, 'home'),
    ]);
    let after = (await getSamba(conn))!;
    expect(after.workgroup).toBe('HOME');
    expect(after.shares.map((s) => s.name)).toEqual(['usb', 'Media']);

    await saveSamba(conn, after, deleteShareChanges(after, after.shares[1]));
    await setSambaEnabled(conn, after, false);
    after = (await getSamba(conn))!;
    expect(after).toMatchObject({ enabled: false, running: false, shares: [{ name: 'usb' }] });
  });
});
