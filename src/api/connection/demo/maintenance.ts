import { makeBackup, serializeUci } from '../../backup-archive';

import type { DemoState } from './state';

/**
 * Backup, restore, firmware and factory reset on the demo router (design §16): the full flow, but only an
 * animation — the router "reboots" and comes back with the same settings.
 */

/**
 * A real tar.gz of the demo's configuration as it is now: every uci config under etc/config, plus the
 * crontab and sysupgrade.conf, so the phone's backup history and its comparisons show the demo's changes.
 */
export function demoBackup(s: DemoState, now = Date.now()): Uint8Array {
  const files: Record<string, string> = { 'etc/crontabs/root': s.admin.crontab, 'etc/sysupgrade.conf': SYSUPGRADE_CONF };
  for (const [name, sections] of Object.entries(s.uci).sort(([a], [b]) => a.localeCompare(b))) {
    files[`etc/config/${name}`] = serializeUci(sections);
  }
  return makeBackup(files, Math.floor(now / 1000));
}

const SYSUPGRADE_CONF = '## This file contains files and directories that should\n## be preserved during an upgrade.\n';

const BACKUP_FILES = [
  'etc/config/dhcp',
  'etc/config/firewall',
  'etc/config/network',
  'etc/config/system',
  'etc/config/wireless',
  'etc/crontabs/root',
];

/** What /proc/mounts shows on an OpenWrt One (UBI overlay). */
export const DEMO_MOUNTS = [
  '/dev/root /rom squashfs ro,relatime,errors=continue 0 0',
  'proc /proc proc rw,nosuid,nodev,noexec,noatime 0 0',
  'sysfs /sys sysfs rw,nosuid,nodev,noexec,noatime 0 0',
  'tmpfs /tmp tmpfs rw,nosuid,nodev,noatime 0 0',
  '/dev/ubi0_2 /overlay ubifs rw,noatime,assert=read-only,ubi=0,vol=2 0 0',
  'overlayfs:/overlay / overlay rw,noatime,lowerdir=/,upperdir=/overlay/upper,workdir=/overlay/work 0 0',
  '',
].join('\n');

type Exec = { code: number; stdout?: string; stderr?: string };

/** Accepts the uploads the maintenance pages make. */
export function demoMaintenanceWrite(s: DemoState, path: string, append: boolean, size: number): boolean {
  if (path !== '/tmp/backup.tar.gz' && path !== '/tmp/firmware.bin') return false;
  s.uploads[path] = (append ? (s.uploads[path] ?? 0) : 0) + size;
  return true;
}

export function demoValidateFirmware(s: DemoState) {
  if (!s.uploads['/tmp/firmware.bin']) return null;
  return {
    tests: { fwtool_signature: true, fwtool_device_match: true },
    valid: true,
    forceable: true,
    allow_backup: true,
  };
}

/** sysupgrade, tar and firstboot as the maintenance pages run them. */
export const maintenanceCommands: Record<string, (s: DemoState, args: string[], now: number) => Exec> = {
  '/bin/tar': (s, args) =>
    args.join(' ') === '-tzf /tmp/backup.tar.gz' && s.uploads['/tmp/backup.tar.gz']
      ? { code: 0, stdout: ['etc/', 'etc/config/', ...BACKUP_FILES].join('\n') + '\n' }
      : { code: 1, stderr: 'tar: /tmp/backup.tar.gz: No such file or directory' },
  '/sbin/sysupgrade': (s, args, now) => {
    const command = args.join(' ');
    if (command === '--list-backup') return { code: 0, stdout: BACKUP_FILES.map((f) => `/${f}`).join('\n') + '\n' };
    if (command === '--restore-backup /tmp/backup.tar.gz') {
      return s.uploads['/tmp/backup.tar.gz'] ? { code: 0 } : { code: 1, stderr: 'no backup' };
    }
    if (args[args.length - 1] === '/tmp/firmware.bin' && s.uploads['/tmp/firmware.bin']) {
      // Flashing and the first boot take a while longer than a reboot.
      delete s.uploads['/tmp/firmware.bin'];
      s.rebootingUntil = now + 20_000;
      return { code: 0 };
    }
    return { code: 1, stderr: 'unsupported' };
  },
  '/sbin/firstboot': (s, args, now) => {
    if (args.join(' ') !== '-r -y') return { code: 1, stderr: 'unsupported' };
    s.rebootingUntil = now + 12_000;
    return { code: 0 };
  },
};
