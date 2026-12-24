import { DemoConnection } from '@/api/connection/demo/connection';
import {
  AsuError,
  asuImageUrl,
  checkAsu,
  planAsuBuild,
  readInstalledPackages,
  runAsuBuild,
  selectAsuImage,
} from '@/api/services/asu';
import { getFirmwareInfo } from '@/api/services/firmware';

import { DEMO_BROKEN_PACKAGE, demoAsuHttp } from './asu-http';
import { demoImage, sha256Hex } from './download';

const fast = { sleep: async () => {}, intervalMs: 0 };

describe('demo Attended Sysupgrade', () => {
  it('builds 25.12.5 for the demo router with its packages', async () => {
    const conn = new DemoConnection(2026, () => 1_800_000_000_000, 0);
    const http = demoAsuHttp();
    const info = await getFirmwareInfo(conn);
    const check = await checkAsu(info, http);
    if (check.status !== 'ok') throw new Error(check.status);
    expect(check.upgrades).toEqual(['25.12.5']);

    const installed = await readInstalledPackages(conn);
    expect(installed?.length).toBeGreaterThan(0);
    const plan = await planAsuBuild(http, info, check.overview, '25.12.5', installed, 'routelink/test');
    expect(plan.request).toMatchObject({
      version: '25.12.5',
      version_code: 'r31000-5a8c3a2e1f',
      target: 'mediatek/filogic',
      profile: 'openwrt,one',
      diff_packages: false,
    });
    expect(plan.request.packages.length).toBeGreaterThan(0);
    expect(plan.request.packages).not.toContain('opkg');

    const steps: string[] = [];
    const done = await runAsuBuild(http, plan.request, { ...fast, onUpdate: (s) => steps.push(s.step) });
    expect(steps).toContain('building_image');
    const image = selectAsuImage(done.images, info);
    expect(image?.type).toBe('sysupgrade');
    expect(image?.sha256).toBe(await sha256Hex(demoImage()));
    expect(asuImageUrl(done.binDir, image!.name)).toMatch(/^https:\/\/sysupgrade\.openwrt\.org\/store\//);
  });

  it('fails a build with a package it cannot find, with the log', async () => {
    const http = demoAsuHttp();
    const conn = new DemoConnection(2026, () => 1_800_000_000_000, 0);
    const info = await getFirmwareInfo(conn);
    const check = await checkAsu(info, http);
    if (check.status !== 'ok') throw new Error(check.status);
    const plan = await planAsuBuild(http, info, check.overview, '25.12.5', null, 'routelink/test');
    const request = { ...plan.request, packages: [DEMO_BROKEN_PACKAGE] };
    const error = await runAsuBuild(http, request, { ...fast, onUpdate: jest.fn() }).catch((e) => e);
    expect(error).toBeInstanceOf(AsuError);
    expect(error.message).toBe('Error: Impossible package selection');
    expect(error.stdout).toContain(DEMO_BROKEN_PACKAGE);
  });
});
