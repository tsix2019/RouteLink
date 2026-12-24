import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UbusCall } from '../ubus/types';
import type { UciSection } from '../uci';
import {
  deleteShareChanges,
  getSamba,
  openToAll,
  parseSamba,
  permissionsChanged,
  saveSamba,
  setSambaEnabled,
  shareAddresses,
  shareChanges,
  sharesOn,
  validateShare,
  validWorkgroup,
  workgroupChanges,
  type SambaState,
  type ShareInput,
} from './samba';

/** /etc/config/ksmbd as luci-app-ksmbd writes it. */
const KSMBD: Record<string, UciSection> = {
  cfg01: {
    '.name': 'cfg01',
    '.type': 'globals',
    '.anonymous': true,
    '.index': 0,
    workgroup: 'HOME',
    description: 'Router',
    interface: 'lan',
  },
  usb: {
    '.name': 'usb',
    '.type': 'share',
    '.index': 1,
    name: 'usb',
    path: '/mnt/sda1',
    read_only: 'no',
    guest_ok: 'yes',
    create_mask: '0666',
    dir_mask: '0777',
  },
  cfg03: {
    '.name': 'cfg03',
    '.type': 'share',
    '.anonymous': true,
    '.index': 2,
    name: 'Backup',
    path: '/mnt/sda1/backup',
    read_only: 'yes',
    users: 'alex, sam',
  },
};
/** /etc/config/samba4: other section types, same options. */
const SAMBA4: Record<string, UciSection> = {
  cfg01: { '.name': 'cfg01', '.type': 'samba', '.index': 0, workgroup: 'WORKGROUP', interface: 'lan' },
  cfg02: {
    '.name': 'cfg02',
    '.type': 'sambashare',
    '.index': 1,
    name: 'media',
    path: '/mnt/sdb1',
    read_only: 'no',
    guest_ok: 'no',
    users: 'alex',
  },
};

const state = (patch: Partial<SambaState> = {}): SambaState => ({
  package: 'ksmbd',
  both: false,
  enabled: true,
  running: true,
  ...parseSamba('ksmbd', KSMBD),
  ...patch,
});
const input = (patch: Partial<ShareInput> = {}): ShareInput => ({
  name: 'Media',
  path: '/mnt/sda1/media',
  readOnly: false,
  guest: false,
  users: '',
  ...patch,
});

describe('parseSamba', () => {
  it('reads ksmbd globals and shares', () => {
    expect(parseSamba('ksmbd', KSMBD)).toEqual({
      workgroup: 'HOME',
      description: 'Router',
      globalSection: 'cfg01',
      shares: [
        { section: 'usb', name: 'usb', path: '/mnt/sda1', readOnly: false, guest: true, users: [] },
        {
          section: 'cfg03',
          name: 'Backup',
          path: '/mnt/sda1/backup',
          readOnly: true,
          guest: false,
          users: ['alex', 'sam'],
        },
      ],
    });
  });

  it('reads samba4, and defaults the workgroup', () => {
    expect(parseSamba('samba4', SAMBA4).shares).toEqual([
      { section: 'cfg02', name: 'media', path: '/mnt/sdb1', readOnly: false, guest: false, users: ['alex'] },
    ]);
    expect(parseSamba('samba4', {}).workgroup).toBe('WORKGROUP');
    // A ksmbd section type means nothing to samba4.
    expect(parseSamba('samba4', KSMBD).shares).toEqual([]);
  });
});

describe('getSamba', () => {
  const services = (s: Record<string, { enabled: boolean; running: boolean }>) => ok(s);

  it('finds ksmbd with its service state', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8')
      .override('uci.get', (c: UbusCall) =>
        (c.params as { config: string }).config === 'ksmbd' ? ok({ values: KSMBD }) : fail('NOT_FOUND'),
      )
      .override('rc.list', services({ ksmbd: { enabled: true, running: false } }));
    await expect(getSamba(conn)).resolves.toMatchObject({
      package: 'ksmbd',
      both: false,
      enabled: true,
      running: false,
      workgroup: 'HOME',
    });
  });

  it('picks the server that starts at boot when both are installed', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8')
      .override('uci.get', (c: UbusCall) =>
        ok({ values: (c.params as { config: string }).config === 'ksmbd' ? KSMBD : SAMBA4 }),
      )
      .override(
        'rc.list',
        services({ ksmbd: { enabled: false, running: false }, samba4: { enabled: true, running: true } }),
      );
    await expect(getSamba(conn)).resolves.toMatchObject({
      package: 'samba4',
      both: true,
      running: true,
      shares: [{ name: 'media' }],
    });
  });

  it('is null without either', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8').override('uci.get', fail('NOT_FOUND'));
    await expect(getSamba(conn)).resolves.toBeNull();
  });
});

describe('validateShare', () => {
  const roots = ['/mnt/sda1'];
  const shares = state().shares;
  it('accepts a share under a mounted partition', () => {
    expect(validateShare(input(), roots, shares)).toEqual({});
    expect(validateShare(input({ path: '/mnt/sda1/' }), roots, shares)).toEqual({});
    expect(validateShare(input({ users: 'alex, @family' }), roots, shares)).toEqual({});
  });

  it.each<[Partial<ShareInput>, ReturnType<typeof validateShare>]>([
    [{ name: '' }, { name: 'required' }],
    [{ name: 'a/b' }, { name: 'invalid' }],
    [{ name: 'trailing.' }, { name: 'invalid' }],
    [{ name: 'homes' }, { name: 'reserved' }],
    [{ name: 'USB' }, { name: 'taken' }],
    [{ path: '' }, { path: 'required' }],
    [{ path: 'mnt/sda1' }, { path: 'invalid' }],
    [{ path: '/mnt/sda1/../../etc' }, { path: 'invalid' }],
    [{ path: '/etc' }, { path: 'outside' }],
    [{ path: '/mnt/sda10' }, { path: 'outside' }],
    [{ users: 'alex;rm' }, { users: 'invalid' }],
  ])('%j → %j', (patch, errors) => expect(validateShare(input(patch), roots, shares)).toEqual(errors));

  it('lets a share keep its own name', () => {
    expect(validateShare(input({ name: 'usb', path: '/mnt/sda1' }), roots, shares, shares[0])).toEqual({});
  });
});

describe('share changes', () => {
  it('adds a share with LuCI defaults', () => {
    expect(shareChanges(state(), input({ name: 'Media Files', users: 'alex sam' }))).toEqual([
      {
        object: 'uci',
        method: 'add',
        params: {
          config: 'ksmbd',
          type: 'share',
          name: 'media_files',
          values: {
            name: 'Media Files',
            path: '/mnt/sda1/media',
            read_only: 'no',
            guest_ok: 'no',
            create_mask: '0666',
            dir_mask: '0777',
            users: 'alex,sam',
          },
        },
      },
    ]);
  });

  it('avoids section names in use, with the samba4 section type', () => {
    const s4 = { ...state(), package: 'samba4' as const, ...parseSamba('samba4', SAMBA4) };
    const usb = {
      ...s4,
      shares: [...s4.shares, { section: 'usb', name: 'x', path: '/x', readOnly: false, guest: false, users: [] }],
    };
    expect(shareChanges(usb, input({ name: 'USB' }))[0].params).toMatchObject({
      config: 'samba4',
      type: 'sambashare',
      name: 'usb_2',
    });
  });

  it('edits a share and drops a cleared user list', () => {
    const backup = state().shares[1];
    expect(shareChanges(state(), input({ name: 'Backup', path: '/mnt/sda1/backup', readOnly: true }), backup)).toEqual([
      {
        object: 'uci',
        method: 'set',
        params: {
          config: 'ksmbd',
          section: 'cfg03',
          values: { name: 'Backup', path: '/mnt/sda1/backup', read_only: 'yes', guest_ok: 'no' },
        },
      },
      { object: 'uci', method: 'delete', params: { config: 'ksmbd', section: 'cfg03', option: 'users' } },
    ]);
    expect(deleteShareChanges(state(), backup)).toEqual([
      { object: 'uci', method: 'delete', params: { config: 'ksmbd', section: 'cfg03' } },
    ]);
  });

  it('notices permission changes', () => {
    const backup = state().shares[1];
    const same = input({ name: 'Renamed', path: '/mnt/sda1/x', readOnly: true, users: 'sam,alex' });
    expect(permissionsChanged(backup, same)).toBe(false);
    expect(permissionsChanged(backup, { ...same, readOnly: false })).toBe(true);
    expect(permissionsChanged(backup, { ...same, guest: true })).toBe(true);
    expect(permissionsChanged(backup, { ...same, users: 'alex' })).toBe(true);
    expect(openToAll({ guest: true, readOnly: false })).toBe(true);
    expect(openToAll({ guest: true, readOnly: true })).toBe(false);
  });

  it('sets the workgroup, adding the globals section if needed', () => {
    expect(workgroupChanges(state(), 'office ')).toEqual([
      { object: 'uci', method: 'set', params: { config: 'ksmbd', section: 'cfg01', values: { workgroup: 'OFFICE' } } },
    ]);
    expect(workgroupChanges(state({ globalSection: undefined }), 'HOME')[0]).toEqual({
      object: 'uci',
      method: 'add',
      params: { config: 'ksmbd', type: 'globals', values: { workgroup: 'HOME', interface: 'lan' } },
    });
    expect(validWorkgroup('WORKGROUP')).toBe(true);
    expect(validWorkgroup('MY GROUP')).toBe(false);
    expect(validWorkgroup('A234567890123456')).toBe(false);
  });
});

describe('service', () => {
  const conn = () =>
    new FixtureConnection('openwrt-24.10.8')
      .override('uci.add', ok({ section: 'x' }))
      .override('uci.apply', ok({}))
      .override('rc.init', ok({}));
  const actions = (c: FixtureConnection) => c.calls.filter((x) => x.object === 'rc').map((x) => x.params);

  it('restarts a running server after saving', async () => {
    const c = conn();
    await saveSamba(c, state(), shareChanges(state(), input()));
    expect(c.calls.map((x) => `${x.object}.${x.method}`)).toEqual(['uci.add', 'uci.apply', 'rc.init']);
    const stopped = conn();
    await saveSamba(stopped, state({ running: false }), shareChanges(state(), input()));
    expect(actions(stopped)).toEqual([]);
  });

  it('switches the server with its init script', async () => {
    const on = conn();
    await setSambaEnabled(on, state(), true);
    expect(actions(on)).toEqual([
      { name: 'ksmbd', action: 'enable' },
      { name: 'ksmbd', action: 'restart' },
    ]);
    const off = conn();
    await setSambaEnabled(off, state(), false);
    expect(actions(off)).toEqual([
      { name: 'ksmbd', action: 'stop' },
      { name: 'ksmbd', action: 'disable' },
    ]);
  });
});

describe('addresses', () => {
  it('gives UNC and smb:// forms', () => {
    expect(shareAddresses('192.168.1.1', 'My Files')).toEqual({
      unc: '\\\\192.168.1.1\\My Files',
      url: 'smb://192.168.1.1/My%20Files',
    });
    expect(shareAddresses('fd00::1', 'usb').url).toBe('smb://[fd00::1]/usb');
  });

  it('finds the shares on a partition', () => {
    expect(sharesOn(state().shares, { mount: '/mnt/sda1' }).map((s) => s.name)).toEqual(['usb', 'Backup']);
    expect(sharesOn(state().shares, { mount: '/mnt/sda' })).toEqual([]);
    expect(sharesOn(state().shares, {})).toEqual([]);
  });
});
