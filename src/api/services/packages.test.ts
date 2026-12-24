import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import { NativeError } from '../http/errors';
import type { UbusError } from '../ubus/errors';
import { OPKG_CALL, PMC, packageRouter as router } from '../../../test/package-router';
import {
  PackageError,
  detectPackageEnv,
  installUploaded,
  parseHelperOutput,
  removePackages,
  trustApkKey,
  updateLists,
  writeFileChunks,
  type PackageEnv,
} from './packages';

describe('detectPackageEnv', () => {
  it('reads OpenWrt 24.10: package-manager-call over opkg', async () => {
    await expect(detectPackageEnv(router())).resolves.toEqual({
      release: '24.10',
      arch: 'x86_64',
      manager: 'opkg',
      helper: PMC,
      uploadPath: '/tmp/upload.ipk',
      updateArgs: ['update'],
      freeKb: 77_557,
      hasLists: true,
    });
  });

  it('reads OpenWrt 23.05: opkg-call, whose ACL only allows "update" with an argument', async () => {
    await expect(
      detectPackageEnv(router({ release: '23.05.6', helper: OPKG_CALL, arch: 'mipsel_24kc' })),
    ).resolves.toMatchObject({
      release: '23.05',
      arch: 'mipsel_24kc',
      helper: OPKG_CALL,
      updateArgs: ['update', '-q'],
    });
  });

  it('reads OpenWrt 25.12: apk with its own feed list and upload path', async () => {
    await expect(
      detectPackageEnv(router({ release: '25.12.5', apk: true, arch: 'aarch64_cortex-a53' })),
    ).resolves.toMatchObject({
      release: '25.12',
      arch: 'aarch64_cortex-a53',
      manager: 'apk',
      uploadPath: '/tmp/upload.apk',
      updateArgs: ['update'],
      hasLists: true,
    });
  });

  it('reads Kwrt 25.12: a snapshot version, and opkg where OpenWrt 25.12 has apk', async () => {
    await expect(detectPackageEnv(router({ release: '25.12-SNAPSHOT' }))).resolves.toMatchObject({
      release: '25.12',
      arch: 'x86_64',
      manager: 'opkg',
      uploadPath: '/tmp/upload.ipk',
    });
  });

  it('notices missing package lists', async () => {
    await expect(detectPackageEnv(router({ lists: false }))).resolves.toMatchObject({ hasLists: false });
    await expect(detectPackageEnv(router({ apk: true, release: '25.12.5', lists: false }))).resolves.toMatchObject({
      hasLists: false,
    });
  });

  it('needs LuCI’s package manager page', async () => {
    await expect(detectPackageEnv(router({ helper: null }))).resolves.toEqual({ unsupported: 'no-helper' });
  });

  it('needs a release version', async () => {
    await expect(detectPackageEnv(router({ release: '' }))).resolves.toEqual({ unsupported: 'not-openwrt' });
  });

  it('reports missing permission when the account cannot even look for the helper', async () => {
    const conn = router().override('file.stat', fail('PERMISSION_DENIED'));
    for (const h of [PMC, OPKG_CALL])
      conn.override(`file.stat.${h.slice(1).replace(/[^a-zA-Z0-9]+/g, '-')}`, fail('PERMISSION_DENIED'));
    await expect(detectPackageEnv(conn)).resolves.toEqual({ unsupported: 'no-permission' });
  });

  it('needs permission to install (root)', async () => {
    await expect(detectPackageEnv(router({ access: false }))).resolves.toEqual({ unsupported: 'no-permission' });
  });

  it('asks about the exact command it will run', async () => {
    const conn = router();
    await detectPackageEnv(conn);
    const asked = conn.calls.filter((c) => c.object === 'session').map((c) => c.params?.object);
    expect(asked).toContain(`${PMC} install /tmp/upload.ipk`);
  });
});

const env: PackageEnv = {
  release: '24.10',
  arch: 'x86_64',
  manager: 'opkg',
  helper: PMC,
  uploadPath: '/tmp/upload.ipk',
  updateArgs: ['update'],
  freeKb: 77_557,
  hasLists: true,
};

describe('writeFileChunks', () => {
  it('writes 32 KB pieces: the first replaces the file, the rest append', async () => {
    const conn = new FixtureConnection('none').override('file.write', ok({}));
    const bytes = new Uint8Array(300 * 1024).map((_, i) => i & 0xff);
    const progress: number[] = [];
    await writeFileChunks(conn, '/tmp/upload.ipk', bytes, undefined, (sent) => progress.push(sent));
    const writes = conn.calls.filter((c) => c.method === 'write').map((c) => c.params as Record<string, unknown>);
    expect(writes).toHaveLength(10);
    expect(writes.map((w) => w.append)).toEqual([false, ...Array(9).fill(true)]);
    expect(writes.every((w) => w.base64 === true && w.path === '/tmp/upload.ipk')).toBe(true);
    const joined = Buffer.concat(writes.map((w) => Buffer.from(String(w.data), 'base64')));
    expect(joined.equals(Buffer.from(bytes))).toBe(true);
    expect(progress[progress.length - 1]).toBe(bytes.length);
  });

  describe('when the router drops the connection', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
    afterEach(() => jest.useRealTimers());

    const dropped = () => ({
      ok: false as const,
      error: new NativeError('ERR_NETWORK', 'unexpected end of stream') as unknown as UbusError,
    });

    /** A router file that drops the given writes, before or after storing the piece. */
    function flakyRouter(drops: Record<number, 'before' | 'after'>) {
      let file = Buffer.alloc(0);
      let n = 0;
      const conn = new FixtureConnection('none')
        .override('file.write', (call) => {
          const p = call.params as { data: string; append: boolean };
          const piece = Buffer.from(p.data, 'base64');
          const drop = drops[n++];
          if (drop === 'before') return dropped();
          file = p.append ? Buffer.concat([file, piece]) : piece;
          return drop === 'after' ? dropped() : ok({});
        })
        .override('file.stat', () => ok({ size: file.length }));
      return { conn, file: () => file };
    }

    const run = async (conn: FixtureConnection, bytes: Uint8Array) => {
      const done = writeFileChunks(conn, '/tmp/upload.ipk', bytes);
      const settled = done.then(
        () => undefined,
        () => undefined,
      );
      for (let i = 0; i < 20; i++) await jest.advanceTimersByTimeAsync(5_000);
      await settled;
      return done;
    };

    const bytes = new Uint8Array(200 * 1024).map((_, i) => (i * 7) & 0xff);

    it.each([
      ['lost', 'before'],
      ['written', 'after'],
    ] as const)('resumes an append whose piece was %s', async (_, when) => {
      const router = flakyRouter({ 2: when, 4: when });
      await run(router.conn, bytes);
      expect(router.file().equals(Buffer.from(bytes))).toBe(true);
    });

    it('repeats a dropped first piece, which replaces the file', async () => {
      const router = flakyRouter({ 0: 'after' });
      await run(router.conn, bytes);
      expect(router.file().equals(Buffer.from(bytes))).toBe(true);
    });

    it('gives up after a few attempts', async () => {
      const router = flakyRouter(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i, 'before' as const])));
      await expect(run(router.conn, bytes)).rejects.toMatchObject({ reason: 'upload' });
    });
  });

  it('fails with the upload reason', async () => {
    const conn = new FixtureConnection('none').override('file.write', fail('PERMISSION_DENIED'));
    await expect(writeFileChunks(conn, '/tmp/upload.ipk', new Uint8Array(10))).rejects.toMatchObject({
      reason: 'upload',
    });
  });
});

describe('helper commands', () => {
  const helperOut = (code: number, stdout = '', stderr = '') =>
    JSON.stringify({ code, pkmcmd: 'opkg', ...(stdout ? { stdout } : {}), ...(stderr ? { stderr } : {}) });

  it('parses the helper JSON, tolerating plain text', () => {
    expect(parseHelperOutput(helperOut(0, 'Installing'))).toEqual({ code: 0, stdout: 'Installing', stderr: '' });
    expect(parseHelperOutput('Usage: ...')).toEqual({ code: -1, stdout: 'Usage: ...', stderr: '' });
  });

  it('updates the lists through cgi-exec', async () => {
    const conn = new FixtureConnection('none').onCgiExec(() => helperOut(0));
    await updateLists(conn, { ...env, helper: OPKG_CALL, updateArgs: ['update', '-q'] });
    expect(conn.execs).toEqual([[OPKG_CALL, 'update', '-q']]);
  });

  it('reports failed list updates', async () => {
    const conn = new FixtureConnection('none').onCgiExec(() => helperOut(255, '', 'wget returned 4'));
    await expect(updateLists(conn, env)).rejects.toEqual(new PackageError('lists', 'wget returned 4'));
  });

  it('installs the uploaded file and returns the output', async () => {
    const conn = new FixtureConnection('none').onCgiExec(() => helperOut(0, 'Installing routelinkd'));
    await expect(installUploaded(conn, env)).resolves.toEqual({ ok: true, output: 'Installing routelinkd' });
    expect(conn.execs).toEqual([[PMC, 'install', '/tmp/upload.ipk']]);
  });

  it('removes packages', async () => {
    const conn = new FixtureConnection('none').onCgiExec(() => helperOut(1, '', 'busy'));
    await expect(removePackages(conn, env, ['luci-app-routelink', 'routelinkd'])).resolves.toEqual({
      ok: false,
      output: 'busy',
    });
    expect(conn.execs).toEqual([[PMC, 'remove', 'luci-app-routelink', 'routelinkd']]);
  });

  it('trusts the apk signing key by writing it to /etc/apk/keys', async () => {
    const conn = new FixtureConnection('none').override('file.write', ok({}));
    await trustApkKey(conn, '-----BEGIN PUBLIC KEY-----\nX\n-----END PUBLIC KEY-----\n');
    expect(conn.calls[0].params).toEqual({
      path: '/etc/apk/keys/routelink.pem',
      data: '-----BEGIN PUBLIC KEY-----\nX\n-----END PUBLIC KEY-----\n',
    });
  });
});
