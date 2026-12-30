import { FixtureConnection, fail, ok } from '../../../../test/fixture-connection';
import type { UciSection } from '../../uci';
import { ActionError } from '../action-error';
import { DEFAULT_LEASE_FILE, parseUpnpLeases, readUpnpLeases, revokeUpnp, upnpLeaseFile, type UpnpLease } from './upnp';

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
  file: FILE,
  line: 1,
  proto: 'udp',
  extPort: 3074,
  ip: '192.0.2.30',
  intPort: 3074,
  expiresAt: 1800003600,
  description: 'Steam Deck',
};
const MEDIA: UpnpLease = {
  file: FILE,
  line: 3,
  proto: 'tcp',
  extPort: 9000,
  ip: '192.0.2.31',
  intPort: 9000,
  description: 'Media:Server',
};

const upnpd = (values: Record<string, string>): UciSection[] => [{ '.name': 'config', '.type': 'upnpd', ...values }];

describe('parseUpnpLeases', () => {
  it('reads protocol, ports, address, expiry and description (colons included) with each line number', () => {
    expect(parseUpnpLeases(TEXT, FILE)).toEqual([STEAM, MEDIA]);
  });

  it('reads nothing from an empty file', () => {
    expect(parseUpnpLeases('', FILE)).toEqual([]);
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

describe('revokeUpnp', () => {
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
    expect(conn.calls.map((c) => `${c.object}.${c.method}`)).toEqual(['file.read']);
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
