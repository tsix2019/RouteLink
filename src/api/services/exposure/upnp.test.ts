import { FixtureConnection, fail, ok } from '../../../../test/fixture-connection';
import type { UciSection } from '../../uci';
import { ActionError } from '../action-error';
import {
  canRevoke,
  DEFAULT_LEASE_FILE,
  getUpnpLeases,
  parseUpnpLeases,
  parseUpnpStatus,
  readUpnpLeases,
  revokeUpnp,
  upnpLeaseFile,
  type UpnpLease,
} from './upnp';

const FILE = '/var/run/miniupnpd.leases';
const TEXT = [
  'UDP:3074:192.0.2.30:3074:1800003600:Steam Deck',
  '',
  'TCP:9000:192.0.2.31:9000:0:Media:Server',
  'garbage',
  'ICMP:1:192.0.2.9:1:0:not a port',
  'TCP:80:2001:db8::1:80:0:not IPv4',
].join('\n');

const STEAM: UpnpLease = {
  ref: { via: 'file', file: FILE, line: 1 },
  proto: 'udp',
  extPort: 3074,
  ip: '192.0.2.30',
  intPort: 3074,
  expiresAt: 1800003600,
  description: 'Steam Deck',
};
const MEDIA: UpnpLease = {
  ref: { via: 'file', file: FILE, line: 3 },
  proto: 'tcp',
  extPort: 9000,
  ip: '192.0.2.31',
  intPort: 9000,
  description: 'Media:Server',
};

/**
 * What luci-app-upnp's get_status answers: one entry per rule in miniupnpd's chain, numbered from 1, with
 * `descr` and `expires` (seconds left) where a lease file line matches the rule.
 */
const NOW_MS = 1_800_000_000_000;
const CAMERA_RULE = { num: '1', proto: 'TCP', extport: 5000, intaddr: '192.0.2.40', intport: 5000, descr: '', expires: 0 };
const STEAM_RULE = { num: '2', proto: 'UDP', extport: 3074, intaddr: '192.0.2.30', intport: 3074, descr: 'Steam Deck', expires: 3600 };
/** A rule no lease line matches (upnpd writes no lease file, or the file lost it). */
const UNLEASED_RULE = { num: '3', proto: 'TCP', extport: 6881, intaddr: '192.0.2.50', intport: 6881 };
const STATUS = { rules: [CAMERA_RULE, STEAM_RULE] };
const STEAM_LUCI: UpnpLease = {
  ref: { via: 'luci', token: 2, revocable: true },
  proto: 'udp',
  extPort: 3074,
  ip: '192.0.2.30',
  intPort: 3074,
  expiresAt: 1_800_003_600,
  description: 'Steam Deck',
};
const CAMERA_LUCI: UpnpLease = {
  ref: { via: 'luci', token: 1, revocable: true },
  proto: 'tcp',
  extPort: 5000,
  ip: '192.0.2.40',
  intPort: 5000,
  description: '',
};
const notRevocable = (l: UpnpLease): UpnpLease => ({ ...l, ref: { ...l.ref, revocable: false } as UpnpLease['ref'] });

const upnpd = (values: Record<string, string>): UciSection[] => [{ '.name': 'config', '.type': 'upnpd', ...values }];
const names = (conn: FixtureConnection) => conn.calls.map((c) => `${c.object}.${c.method}`);

describe('parseUpnpLeases', () => {
  it('reads protocol, ports, address, expiry and description (colons included) with each line number', () => {
    expect(parseUpnpLeases(TEXT, FILE)).toEqual([STEAM, MEDIA]);
  });

  it('reads nothing from an empty file', () => {
    expect(parseUpnpLeases('', FILE)).toEqual([]);
  });
});

describe('parseUpnpStatus', () => {
  it('maps leased rules to leases with their rule number; remaining seconds become a unix time', () => {
    expect(parseUpnpStatus(STATUS, NOW_MS)).toEqual([CAMERA_LUCI, STEAM_LUCI]);
  });

  it('leaves out a rule without a lease line, and then revokes none (num no longer names the lease line)', () => {
    expect(parseUpnpStatus({ rules: [CAMERA_RULE, UNLEASED_RULE, STEAM_RULE] }, NOW_MS)).toEqual([
      notRevocable(CAMERA_LUCI),
      notRevocable(STEAM_LUCI),
    ]);
  });

  it('skips entries it cannot read; one that is not leased still stops revoking', () => {
    const garbage = [{ num: 'x', proto: 'TCP', extport: 81, intaddr: '192.0.2.9', intport: 81, expires: 5 }, null, 7];
    expect(parseUpnpStatus({ rules: [STEAM_RULE, ...garbage] }, NOW_MS)).toEqual([STEAM_LUCI]);
    expect(parseUpnpStatus({ rules: [STEAM_RULE, { num: '9', proto: 'ICMP' }] }, NOW_MS)).toEqual([notRevocable(STEAM_LUCI)]);
  });

  it('has nothing to say without a rules list (an older luci-app-upnp)', () => {
    expect(parseUpnpStatus({}, NOW_MS)).toBeNull();
    expect(parseUpnpStatus(null, NOW_MS)).toBeNull();
    expect(parseUpnpStatus({ rules: [] }, NOW_MS)).toEqual([]);
  });
});

describe('canRevoke', () => {
  it('allows lease file lines and luci rules that line up with their lease', () => {
    expect([STEAM, STEAM_LUCI, notRevocable(STEAM_LUCI)].map(canRevoke)).toEqual([true, true, false]);
  });
});

describe('upnpLeaseFile', () => {
  it('takes upnpd’s upnp_lease_file, else the package default', () => {
    expect(upnpLeaseFile(upnpd({ upnp_lease_file: '/tmp/upnp.leases' }))).toBe('/tmp/upnp.leases');
    expect(upnpLeaseFile(upnpd({}))).toBe(DEFAULT_LEASE_FILE);
    expect(upnpLeaseFile(upnpd({ upnp_lease_file: 'relative' }))).toBe(DEFAULT_LEASE_FILE);
    expect(upnpLeaseFile([])).toBe(DEFAULT_LEASE_FILE);
  });
});

describe('readUpnpLeases', () => {
  it('reads the file through file read when cgi-download is not there', async () => {
    const conn = new FixtureConnection('none').override('file.read', ok({ data: TEXT }));
    await expect(readUpnpLeases(conn, FILE)).resolves.toEqual([STEAM, MEDIA]);
    expect(conn.calls).toEqual([{ object: 'file', method: 'read', params: { path: FILE } }]);
  });

  it('prefers cgi-download (rpcd refuses paths behind /var/run)', async () => {
    const cgiRead = jest.fn(async () => TEXT);
    const conn = Object.assign(new FixtureConnection('none'), { cgiRead });
    await expect(readUpnpLeases(conn, FILE)).resolves.toHaveLength(2);
    expect(cgiRead).toHaveBeenCalledWith(FILE);
  });

  it('has no mappings when miniupnpd has not written the file yet', async () => {
    const conn = new FixtureConnection('none').override('file.read', fail('NOT_FOUND'));
    await expect(readUpnpLeases(conn, FILE)).resolves.toEqual([]);
  });

  it('passes other errors on', async () => {
    const conn = new FixtureConnection('none').override('file.read', fail('PERMISSION_DENIED'));
    await expect(readUpnpLeases(conn, FILE)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('getUpnpLeases', () => {
  const CONFIG = upnpd({ upnp_lease_file: FILE });

  it('asks luci-app-upnp first (stock ACLs grant get_status, not the lease file)', async () => {
    const conn = new FixtureConnection('none').override('luci.upnp.get_status', ok(STATUS));
    await expect(getUpnpLeases(conn, CONFIG, NOW_MS)).resolves.toEqual([CAMERA_LUCI, STEAM_LUCI]);
    expect(names(conn)).toEqual(['luci.upnp.get_status']);
  });

  it.each(['METHOD_NOT_FOUND', 'NOT_FOUND', 'PERMISSION_DENIED', 'ACCESS_DENIED'] as const)(
    'reads the lease file when luci-app-upnp answers %s',
    async (code) => {
      const conn = new FixtureConnection('none')
        .override('luci.upnp.get_status', fail(code))
        .override('file.read', ok({ data: TEXT }));
      await expect(getUpnpLeases(conn, CONFIG, NOW_MS)).resolves.toEqual([STEAM, MEDIA]);
    },
  );

  it('reads the lease file when get_status has no rules list', async () => {
    const conn = new FixtureConnection('none')
      .override('luci.upnp.get_status', ok({}))
      .override('file.read', ok({ data: TEXT }));
    await expect(getUpnpLeases(conn, CONFIG, NOW_MS)).resolves.toEqual([STEAM, MEDIA]);
  });

  it('passes other errors on', async () => {
    const conn = new FixtureConnection('none').override('luci.upnp.get_status', fail('TIMEOUT'));
    await expect(getUpnpLeases(conn, CONFIG, NOW_MS)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});

describe('revokeUpnp through luci-app-upnp', () => {
  // A mapping was added in front of it since the list was read: it is rule 3 now.
  const MOVED = {
    rules: [{ ...CAMERA_RULE, extport: 6000, intport: 6000, intaddr: '192.0.2.41' }, CAMERA_RULE, STEAM_RULE].map((r, i) => ({
      ...r,
      num: String(i + 1),
    })),
  };

  it('reads the rules again and deletes the number the mapping has now', async () => {
    const conn = new FixtureConnection('none')
      .override('luci.upnp.get_status', ok(MOVED))
      .override('luci.upnp.delete_rule', ok({ result: 'OK' }));
    await revokeUpnp(conn, STEAM_LUCI);
    expect(conn.calls).toEqual([
      { object: 'luci.upnp', method: 'get_status', params: {} },
      { object: 'luci.upnp', method: 'delete_rule', params: { token: '3' } },
    ]);
  });

  it('does nothing when the mapping is already gone', async () => {
    const conn = new FixtureConnection('none').override('luci.upnp.get_status', ok({ rules: [CAMERA_RULE] }));
    await revokeUpnp(conn, STEAM_LUCI);
    expect(names(conn)).toEqual(['luci.upnp.get_status']);
  });

  it('refuses, without delete_rule, once a rule without a lease line has turned up', async () => {
    const conn = new FixtureConnection('none').override('luci.upnp.get_status', ok({ rules: [UNLEASED_RULE, STEAM_RULE] }));
    const error = await revokeUpnp(conn, STEAM_LUCI).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ActionError);
    expect(error).toMatchObject({ code: 'upnp-revoke-unmatched' });
    expect(names(conn)).toEqual(['luci.upnp.get_status']);
  });

  it('refuses when the mapping itself has lost its lease line', async () => {
    const unleased = { num: '2', proto: 'UDP', extport: 3074, intaddr: '192.0.2.30', intport: 3074 };
    const conn = new FixtureConnection('none').override('luci.upnp.get_status', ok({ rules: [CAMERA_RULE, unleased] }));
    await expect(revokeUpnp(conn, STEAM_LUCI)).rejects.toMatchObject({ code: 'upnp-revoke-unmatched' });
    expect(names(conn)).toEqual(['luci.upnp.get_status']);
  });

  it('refuses when get_status no longer answers with a rules list, rather than taking the mapping as gone', async () => {
    const conn = new FixtureConnection('none').override('luci.upnp.get_status', ok({}));
    await expect(revokeUpnp(conn, STEAM_LUCI)).rejects.toMatchObject({ name: 'ActionError', code: 'upnp-revoke' });
    expect(names(conn)).toEqual(['luci.upnp.get_status']);
  });

  it('reports a refusal from delete_rule', async () => {
    const conn = new FixtureConnection('none')
      .override('luci.upnp.get_status', ok(STATUS))
      .override('luci.upnp.delete_rule', ok({ result: 'Bad request' }));
    const error = await revokeUpnp(conn, STEAM_LUCI).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ActionError);
    expect(error).toMatchObject({ code: 'upnp-revoke', message: 'Bad request' });
  });

  it('reports other ubus failures as a failed revoke, and lets a refused call through', async () => {
    const failing = new FixtureConnection('none')
      .override('luci.upnp.get_status', ok(STATUS))
      .override('luci.upnp.delete_rule', fail('UNKNOWN', 'luci.upnp.delete_rule'));
    await expect(revokeUpnp(failing, STEAM_LUCI)).rejects.toMatchObject({ name: 'ActionError', code: 'upnp-revoke' });
    const refused = new FixtureConnection('none').override('luci.upnp.get_status', fail('ACCESS_DENIED'));
    await expect(revokeUpnp(refused, STEAM_LUCI)).rejects.toMatchObject({ name: 'UbusError', code: 'ACCESS_DENIED' });
  });
});

describe('revokeUpnp from the lease file (no luci-app-upnp)', () => {
  // A mapping was added in front of it since the list was read: it is on line 2 now.
  const MOVED = `TCP:5000:192.0.2.40:5000:0:Camera\n${TEXT}`;

  it('asks luci-app-upnp to drop the line the mapping is on now', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: MOVED }))
      .override('luci.upnp.delete_rule', ok({ result: 'OK' }));
    await revokeUpnp(conn, STEAM);
    expect(conn.calls.at(-1)).toEqual({ object: 'luci.upnp', method: 'delete_rule', params: { token: '2' } });
  });

  it('without luci-app-upnp, removes the line itself and restarts miniupnpd', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: MOVED }))
      .override('file.exec', ok({ code: 0 }))
      .override('rc.init', ok({}));
    await revokeUpnp(conn, STEAM);
    const rest = conn.calls.slice(-2);
    expect(rest[0]).toMatchObject({
      object: 'file',
      method: 'exec',
      params: { command: '/bin/sed', params: ['-i', '-e', '2d', FILE] },
    });
    expect(rest[1]).toMatchObject({ object: 'rc', method: 'init', params: { name: 'miniupnpd', action: 'restart' } });
  });

  it('does nothing when the mapping is already gone', async () => {
    const conn = new FixtureConnection('none').override('file.read', ok({ data: 'TCP:5000:192.0.2.40:5000:0:Camera\n' }));
    await revokeUpnp(conn, STEAM);
    expect(names(conn)).toEqual(['file.read']);
  });

  it('reports a refusal from luci-app-upnp', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: TEXT }))
      .override('luci.upnp.delete_rule', ok({ result: 'Bad request' }));
    const error = await revokeUpnp(conn, STEAM).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ActionError);
    expect(error).toMatchObject({ code: 'upnp-revoke', message: 'Bad request' });
  });

  it('reports a failed sed', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: TEXT }))
      .override('file.exec', ok({ code: 1, stderr: 'sed: read-only file system' }));
    await expect(revokeUpnp(conn, STEAM)).rejects.toMatchObject({
      code: 'upnp-revoke',
      message: 'sed: read-only file system',
    });
  });
});
