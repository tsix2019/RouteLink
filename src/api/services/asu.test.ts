import {
  applyPackageChanges,
  asuImageUrl,
  asuPrecheck,
  asuUpgradeVersions,
  buildRequest,
  checkAsu,
  parseBuildResponse,
  planAsuBuild,
  runAsuBuild,
  selectAsuImage,
  serverDetail,
  userPackages,
  AsuCancelled,
  AsuError,
  type AsuHttp,
  type AsuOverview,
  type AsuResponse,
} from './asu';
import type { FirmwareInfo } from './firmware';
import type { PackageInfo } from './package-list';

const ONE: FirmwareInfo = {
  distribution: 'OpenWrt',
  version: '24.10.7',
  revision: 'r28995-1b4f7a3c2d',
  target: 'mediatek/filogic',
  board: 'openwrt,one',
  model: 'OpenWrt One',
  rootfs: 'squashfs',
  efi: false,
  description: 'OpenWrt 24.10.7 r28995-1b4f7a3c2d',
};

/** Trimmed from sysupgrade.openwrt.org/api/v1/overview. */
const OVERVIEW: AsuOverview = {
  latest: ['25.12.7', '24.10.8'],
  branches: {
    '25.12': {
      versions: ['25.12.7', '25.12.6', '25.12.0-rc1', '25.12-SNAPSHOT'],
      targets: { 'mediatek/filogic': 'aarch64_cortex-a53', 'x86/64': 'x86_64' },
      package_changes: [
        { source: 'luci-app-opkg', target: 'luci-app-package-manager', revision: 27897 },
        { source: 'opkg', target: 'apk-mbedtls', revision: 28056 },
        { source: 'luci-app-diag-core', revision: 25984, mandatory: true },
      ],
    },
    '24.10': {
      versions: ['24.10.8', '24.10.7', '24.10.0'],
      targets: { 'mediatek/filogic': 'aarch64_cortex-a53', 'x86/64': 'x86_64', 'ramips/mt7621': 'mipsel_24kc' },
    },
    '23.05': { versions: ['23.05.6', '23.05.5'], targets: { 'ramips/mt7621': 'mipsel_24kc' } },
  },
};

const REVISIONS: Record<string, string> = {
  '24.10.7/mediatek/filogic': 'r28995-1b4f7a3c2d',
  '24.10.8/mediatek/filogic': 'r29233-443ec4032a',
  '25.12.7/mediatek/filogic': 'r33553-be3d18fc70',
};

function server(build: AsuResponse[] = []): AsuHttp & { posted: unknown[]; urls: string[] } {
  const posted: unknown[] = [];
  const urls: string[] = [];
  return {
    posted,
    urls,
    get: async (url) => {
      urls.push(url);
      if (url.endsWith('/api/v1/overview')) return { status: 200, body: OVERVIEW };
      const rev = /\/api\/v1\/revision\/(.+)$/.exec(url)?.[1];
      if (rev) {
        return REVISIONS[rev] ? { status: 200, body: { revision: REVISIONS[rev] } } : { status: 404, body: {} };
      }
      if (url.includes('/api/v1/build/')) return build.shift() ?? { status: 500, body: { detail: 'empty' } };
      return { status: 404, body: {} };
    },
    post: async (url, body) => {
      urls.push(url);
      posted.push(body);
      return build.shift() ?? { status: 500, body: { detail: 'empty' } };
    },
  };
}

describe('asuPrecheck', () => {
  it.each<[Partial<FirmwareInfo>, string | null]>([
    [{}, null],
    [{ distribution: 'ImmortalWrt' }, 'distribution'],
    [{ distribution: 'iStoreOS' }, 'distribution'],
    // Kwrt and iStoreOS keep "OpenWrt" as the distribution but say who they are elsewhere.
    [{ description: 'Kwrt 24.10.2 r28739-d9340319c6 by kiddin9' }, 'distribution'],
    [{ description: 'iStoreOS 24.10.1 2025050916' }, 'distribution'],
    [{ version: 'SNAPSHOT' }, 'version'],
    [{ version: '24.10.0-rc4' }, 'version'],
    [{ version: '24.10-SNAPSHOT' }, 'version'],
    [{ board: '' }, 'target'],
  ])('%j → %s', (patch, expected) => {
    expect(asuPrecheck({ ...ONE, ...patch })).toBe(expected);
  });
});

describe('asuUpgradeVersions', () => {
  it('offers the newer releases of this and later branches that build the target', () => {
    expect(asuUpgradeVersions(ONE, OVERVIEW)).toEqual(['25.12.7', '24.10.8']);
    expect(asuUpgradeVersions({ ...ONE, version: '24.10.8' }, OVERVIEW)).toEqual(['25.12.7']);
    expect(asuUpgradeVersions({ ...ONE, version: '25.12.7' }, OVERVIEW)).toEqual([]);
  });
  it('skips branches without the target', () => {
    expect(asuUpgradeVersions({ ...ONE, version: '23.05.5', target: 'ramips/mt7621' }, OVERVIEW)).toEqual(['24.10.8']);
  });
});

describe('checkAsu', () => {
  it('finds the upgrades of an official build', async () => {
    const http = server();
    const r = await checkAsu(ONE, http);
    expect(r).toMatchObject({ status: 'ok', upgrades: ['25.12.7', '24.10.8'] });
    expect(http.urls).toContain('https://sysupgrade.openwrt.org/api/v1/revision/24.10.7/mediatek/filogic');
  });
  it('tells a fork that kept the name by its revision', async () => {
    expect(await checkAsu({ ...ONE, revision: 'r28995-0000000000', description: undefined }, server())).toEqual({
      status: 'unsupported',
      reason: 'custom-build',
    });
  });
  it('turns away unknown versions and targets without asking for a revision', async () => {
    expect(await checkAsu({ ...ONE, version: '24.10.5' }, server())).toEqual({
      status: 'unsupported',
      reason: 'version',
    });
    expect(await checkAsu({ ...ONE, target: 'ramips/mt7620' }, server())).toEqual({
      status: 'unsupported',
      reason: 'target',
    });
  });
  it('does not ask the server for forks', async () => {
    const http = server();
    expect(await checkAsu({ ...ONE, distribution: 'ImmortalWrt' }, http)).toMatchObject({ reason: 'distribution' });
    expect(http.urls).toEqual([]);
  });
  it('reports a server that is down', async () => {
    const http: AsuHttp = { get: async () => ({ status: 503, body: { detail: 'maintenance' } }), post: jest.fn() };
    await expect(checkAsu(ONE, http)).rejects.toThrow('overview: maintenance');
  });
});

const pkg = (name: string, depends: string[] = [], auto?: boolean): PackageInfo => ({
  name,
  version: '1',
  depends,
  ...(auto === undefined ? {} : { auto }),
});

describe('userPackages', () => {
  it('keeps top-level packages and leaves dependencies and the kernel to the build', () => {
    const installed = [
      pkg('kernel'),
      pkg('libc'),
      pkg('luci', ['luci-base', 'libc']),
      pkg('luci-base', ['libc'], true),
      pkg('luci-app-sqm', ['sqm-scripts', 'luci-base']),
      pkg('sqm-scripts', ['tc'], false),
      pkg('tc', ['libc'], true),
      pkg('htop', ['libncurses6']),
      pkg('libncurses6', ['libc'], true),
      pkg('kmod-usb-storage', ['kernel']),
    ];
    expect(userPackages(installed)).toEqual(['htop', 'kmod-usb-storage', 'luci', 'luci-app-sqm']);
  });
  it('works on apk lists, where nothing says how a package got there', () => {
    expect(userPackages([pkg('wireguard-tools', ['libc']), pkg('libc')])).toEqual(['wireguard-tools']);
  });
});

describe('applyPackageChanges', () => {
  const changes = OVERVIEW.branches['25.12'].package_changes!;
  it('renames and drops packages up to the target revision', () => {
    expect(applyPackageChanges(['opkg', 'luci-app-opkg', 'htop', 'luci-app-diag-core'], changes, 33553)).toEqual([
      'apk-mbedtls',
      'htop',
      'luci-app-package-manager',
    ]);
  });
  it('leaves changes after the target revision alone', () => {
    expect(applyPackageChanges(['opkg', 'luci-app-opkg'], changes, 27900)).toEqual([
      'luci-app-package-manager',
      'opkg',
    ]);
  });
});

describe('buildRequest', () => {
  it('builds the POST body: board name as the profile, packages added to the defaults', () => {
    expect(
      buildRequest(ONE, '25.12.7', ['luci', 'htop'], { versionCode: 'r33553-be3d18fc70', client: 'routelink/1.0' }),
    ).toEqual({
      distro: 'openwrt',
      version: '25.12.7',
      version_code: 'r33553-be3d18fc70',
      target: 'mediatek/filogic',
      profile: 'openwrt,one',
      packages: ['htop', 'luci'],
      diff_packages: false,
      filesystem: 'squashfs',
      client: 'routelink/1.0',
    });
  });
  it('leaves out an unknown filesystem and a missing revision', () => {
    const r = buildRequest({ ...ONE, rootfs: 'overlay' }, '24.10.8', [], { client: 'routelink' });
    expect(r).not.toHaveProperty('filesystem');
    expect(r).not.toHaveProperty('version_code');
  });
});

describe('planAsuBuild', () => {
  it('fetches the target revision and renames packages for the new branch', async () => {
    const plan = await planAsuBuild(
      server(),
      ONE,
      OVERVIEW,
      '25.12.7',
      [pkg('luci-app-opkg'), pkg('htop'), pkg('libc')],
      'routelink',
    );
    expect(plan.kept).toEqual(['htop', 'libc', 'luci-app-opkg']);
    expect(plan.versionCode).toBe('r33553-be3d18fc70');
    expect(plan.request.packages).toEqual(['htop', 'libc', 'luci-app-package-manager']);
  });
  it('builds the defaults when the package list cannot be read', async () => {
    const plan = await planAsuBuild(server(), ONE, OVERVIEW, '24.10.8', null, 'routelink');
    expect(plan.request.packages).toEqual([]);
  });
});

describe('parseBuildResponse', () => {
  it('reads a queued or running build', () => {
    expect(
      parseBuildResponse({
        status: 202,
        body: { status: 202, detail: 'queued', queue_position: 3, request_hash: 'abc', imagebuilder_status: 'init' },
      }),
    ).toEqual({ state: 'building', hash: 'abc', step: 'init', queuePosition: 3 });
    expect(parseBuildResponse({ status: 202, body: { detail: 'started', request_hash: 'abc' } })).toEqual({
      state: 'building',
      hash: 'abc',
      step: 'started',
    });
  });
  it('reads a finished build', () => {
    const body = {
      request_hash: 'abc',
      bin_dir: 'abc',
      version_number: '25.12.7',
      version_code: 'r33553-be3d18fc70',
      images: [{ name: 'x.itb', sha256: 'ff', type: 'sysupgrade', filesystem: 'squashfs' }],
    };
    expect(parseBuildResponse({ status: 200, body })).toEqual({
      state: 'done',
      hash: 'abc',
      binDir: 'abc',
      images: body.images,
      versionNumber: '25.12.7',
      versionCode: 'r33553-be3d18fc70',
    });
  });
  it('keeps what the server said about a failed build', () => {
    expect(
      parseBuildResponse({
        status: 500,
        body: {
          detail: 'Error: Impossible package selection',
          stdout: 'Collected errors:\n * pkg_hash_check_unresolved: cannot find dependency kmod-foo',
          stderr: '',
          request_hash: 'abc',
        },
      }),
    ).toEqual({
      state: 'failed',
      status: 500,
      detail: 'Error: Impossible package selection',
      stdout: 'Collected errors:\n * pkg_hash_check_unresolved: cannot find dependency kmod-foo',
    });
  });
  it('flattens validation errors', () => {
    const body = { detail: [{ loc: ['body', 'packages', 0], msg: 'String should match pattern' }] };
    expect(serverDetail(body)).toBe('packages.0: String should match pattern');
    expect(parseBuildResponse({ status: 422, body })).toMatchObject({
      state: 'failed',
      detail: 'packages.0: String should match pattern',
    });
    expect(parseBuildResponse({ status: 502, body: null })).toMatchObject({ detail: 'HTTP 502' });
  });
});

describe('selectAsuImage', () => {
  const images = [
    { name: 'factory.bin', sha256: '1', type: 'factory', filesystem: 'squashfs' },
    { name: 'sysupgrade.itb', sha256: '2', type: 'sysupgrade', filesystem: 'squashfs' },
  ];
  it('takes the sysupgrade image of the same filesystem', () => {
    expect(selectAsuImage(images, ONE)?.name).toBe('sysupgrade.itb');
    expect(selectAsuImage(images, { ...ONE, rootfs: 'ext4' })).toBeNull();
  });
  it('takes the combined image for the boot method on x86', () => {
    const x86 = { ...ONE, target: 'x86/64', efi: true };
    const list = [
      { name: 'combined.img.gz', sha256: '1', type: 'combined', filesystem: 'squashfs' },
      { name: 'combined-efi.img.gz', sha256: '2', type: 'combined-efi', filesystem: 'squashfs' },
    ];
    expect(selectAsuImage(list, x86)?.name).toBe('combined-efi.img.gz');
    expect(selectAsuImage(list, { ...x86, efi: false })?.name).toBe('combined.img.gz');
  });
  it('falls back to a single non-factory type', () => {
    expect(selectAsuImage([{ name: 'a.trx', sha256: '1', type: 'trx' }], ONE)?.name).toBe('a.trx');
  });
  it('builds the download URL', () => {
    expect(asuImageUrl('abc', 'x.itb')).toBe('https://sysupgrade.openwrt.org/store/abc/x.itb');
  });
});

describe('runAsuBuild', () => {
  const request = buildRequest(ONE, '25.12.7', ['htop'], { client: 'routelink' });
  const done: AsuResponse = {
    status: 200,
    body: { request_hash: 'abc', bin_dir: 'abc', images: [], version_number: '25.12.7', version_code: 'r1' },
  };
  const opts = { sleep: async () => {}, intervalMs: 1 };

  it('posts once, then polls by hash until the image is ready', async () => {
    const http = server([
      { status: 202, body: { request_hash: 'abc', detail: 'queued', queue_position: 2 } },
      { status: 202, body: { request_hash: 'abc', imagebuilder_status: 'building_image' } },
      done,
    ]);
    const updates: string[] = [];
    const r = await runAsuBuild(http, request, { ...opts, onUpdate: (s) => updates.push(s.step) });
    expect(r).toMatchObject({ state: 'done', binDir: 'abc' });
    expect(http.posted).toEqual([request]);
    expect(http.urls).toEqual([
      'https://sysupgrade.openwrt.org/api/v1/build',
      'https://sysupgrade.openwrt.org/api/v1/build/abc',
      'https://sysupgrade.openwrt.org/api/v1/build/abc',
    ]);
    expect(updates).toEqual(['queued', 'building_image']);
  });
  it('returns a cached build straight away', async () => {
    const r = await runAsuBuild(server([done]), request, { ...opts, onUpdate: jest.fn() });
    expect(r.state).toBe('done');
  });
  it('throws the server error with its output', async () => {
    const http = server([
      { status: 202, body: { request_hash: 'abc', detail: 'queued' } },
      { status: 500, body: { detail: 'Error: Impossible package selection', stderr: 'missing kmod-foo' } },
    ]);
    const error = await runAsuBuild(http, request, { ...opts, onUpdate: jest.fn() }).catch((e) => e);
    expect(error).toBeInstanceOf(AsuError);
    expect(error).toMatchObject({
      status: 500,
      message: 'Error: Impossible package selection',
      stderr: 'missing kmod-foo',
    });
  });
  it('stops when cancelled or too slow', async () => {
    const queued = () => ({ status: 202, body: { request_hash: 'abc', detail: 'queued' } });
    await expect(
      runAsuBuild(server([queued(), queued()]), request, { ...opts, onUpdate: jest.fn(), isCancelled: () => true }),
    ).rejects.toBeInstanceOf(AsuCancelled);
    let t = 0;
    await expect(
      runAsuBuild(server([queued(), queued(), queued()]), request, {
        ...opts,
        onUpdate: jest.fn(),
        timeoutMs: 10,
        now: () => (t += 6),
      }),
    ).rejects.toThrow('timeout');
  });
});
