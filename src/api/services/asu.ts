import type { RouterConnection } from '../connection/types';
import type { FirmwareInfo } from './firmware';
import { listInstalled, type PackageInfo } from './package-list';
import { detectPackageEnv } from './packages';

/**
 * Online upgrade that keeps the installed packages, through OpenWrt's Attended Sysupgrade server (ASU,
 * https://sysupgrade.openwrt.org, API in its /docs). The phone asks the server to build an image of the new
 * release with this router's packages, polls until it is ready and downloads it; the router itself needs no
 * internet. The image then goes through the normal firmware flow (upload, validate, sysupgrade).
 *
 * Everything here talks to the server through `AsuHttp`, so the demo router can answer with a simulated build.
 * The request follows what luci-app-attendedsysupgrade sends, except `diff_packages: false`: the packages are
 * added to the release's defaults, so a short list can never drop the Wi-Fi drivers.
 */

export const ASU_URL = 'https://sysupgrade.openwrt.org';

export interface AsuResponse {
  status: number;
  body: unknown;
}
export interface AsuHttp {
  get(url: string): Promise<AsuResponse>;
  post(url: string, body: unknown): Promise<AsuResponse>;
}

export interface PackageChange {
  source: string;
  /** Missing: the package was dropped. */
  target?: string;
  revision: number;
  mandatory?: boolean;
}
export interface AsuBranch {
  versions: string[];
  /** "mediatek/filogic" → package architecture. */
  targets: Record<string, string>;
  package_changes?: PackageChange[];
  enabled?: boolean;
  snapshot?: boolean;
}
export interface AsuOverview {
  /** Newest release of each maintained branch. */
  latest: string[];
  branches: Record<string, AsuBranch>;
}

export type AsuUnsupported =
  /** Not OpenWrt at all (ImmortalWrt, iStoreOS, Kwrt… say so in distribution or description). */
  | 'distribution'
  /** Snapshot, release candidate or a version the server has never heard of. */
  | 'version'
  /** The server builds nothing for this target. */
  | 'target'
  /** Calls itself OpenWrt, but the revision is not the official build of that version (forks, self-built). */
  | 'custom-build';

/** Forks that report distribution "OpenWrt" but name themselves in the description or revision. */
const FORKS = /immortalwrt|istoreos|kwrt|lede|qwrt|friendlywrt|x-wrt|openwrt-?ai|lienol|padavan/i;
const RELEASE = /^\d+\.\d+\.\d+$/;

/** What can be told without asking the server. */
export function asuPrecheck(info: FirmwareInfo): AsuUnsupported | null {
  if (info.distribution !== 'OpenWrt' || FORKS.test(`${info.description ?? ''} ${info.revision}`)) {
    return 'distribution';
  }
  if (!RELEASE.test(info.version)) return 'version';
  if (!info.target.includes('/') || !info.board) return 'target';
  return null;
}

export const branchOf = (version: string) => version.replace('-SNAPSHOT', '').split('.').slice(0, 2).join('.');

/** "r29233-443ec4032a" → 29233. */
export const revisionCount = (revision: string) => Number(/^r(\d+)/.exec(revision)?.[1] ?? 0);

const parts = (v: string) => v.split(/[.-]/).map((p) => Number(p) || 0);
function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  }
  return 0;
}

/** Newer final releases on the current branch or later ones that build this target, newest first. */
export function asuUpgradeVersions(info: FirmwareInfo, overview: AsuOverview): string[] {
  const branch = branchOf(info.version);
  return [...new Set(overview.latest)]
    .filter((v) => RELEASE.test(v) && compareVersions(v, info.version) > 0)
    .filter((v) => compareVersions(branchOf(v), branch) >= 0)
    .filter((v) => {
      const b = overview.branches[branchOf(v)];
      return !!b && b.enabled !== false && !!b.targets?.[info.target];
    })
    .sort((a, b) => compareVersions(b, a));
}

export type AsuCheck =
  | { status: 'unsupported'; reason: AsuUnsupported }
  | { status: 'ok'; upgrades: string[]; overview: AsuOverview };

const fail = (what: string, r: AsuResponse) => new AsuError(r.status, `${what}: ${serverDetail(r.body) || r.status}`);

/** The official revision of a release for a target, as the server knows it. */
export async function asuRevision(http: AsuHttp, version: string, target: string): Promise<string | null> {
  const r = await http.get(`${ASU_URL}/api/v1/revision/${version}/${target}`);
  if (r.status === 404 || r.status === 422) return null;
  if (r.status !== 200) throw fail('revision', r);
  const revision = (r.body as { revision?: unknown } | null)?.revision;
  return typeof revision === 'string' ? revision : null;
}

export async function checkAsu(info: FirmwareInfo, http: AsuHttp): Promise<AsuCheck> {
  const pre = asuPrecheck(info);
  if (pre) return { status: 'unsupported', reason: pre };
  const r = await http.get(`${ASU_URL}/api/v1/overview`);
  if (r.status !== 200) throw fail('overview', r);
  const overview = r.body as AsuOverview;
  const branch = overview.branches?.[branchOf(info.version)];
  if (!branch?.versions?.includes(info.version)) return { status: 'unsupported', reason: 'version' };
  if (!branch.targets?.[info.target]) return { status: 'unsupported', reason: 'target' };
  const official = await asuRevision(http, info.version, info.target);
  if (!official) return { status: 'unsupported', reason: 'target' };
  if (official !== info.revision) return { status: 'unsupported', reason: 'custom-build' };
  return { status: 'ok', upgrades: asuUpgradeVersions(info, overview), overview };
}

/**
 * The packages to carry over: installed on purpose (not as a dependency) and needed by nothing else that is
 * installed. The release adds its own defaults and the board's drivers, and resolves dependencies itself.
 */
export function userPackages(installed: PackageInfo[]): string[] {
  const needed = new Set(installed.flatMap((p) => p.depends));
  return [
    ...new Set(
      installed
        .filter((p) => p.auto !== true && !needed.has(p.name))
        .map((p) => p.name)
        .filter((n) => n !== 'kernel' && !n.startsWith('kernel-')),
    ),
  ].sort();
}

/**
 * Renames and removals between releases (opkg → apk, luci-app-opkg → luci-app-package-manager …), as the
 * server lists them for the target branch; only those in or before the target revision apply.
 */
export function applyPackageChanges(packages: string[], changes: PackageChange[], targetRevision: number): string[] {
  let out = [...packages];
  for (const c of changes) {
    if (c.revision > targetRevision || !out.includes(c.source)) continue;
    out = out.flatMap((p) => (p !== c.source ? [p] : c.target ? [c.target] : []));
  }
  return [...new Set(out)].sort();
}

const FILESYSTEMS = ['squashfs', 'ext4', 'ubifs', 'erofs', 'jffs2', 'jffs2-nand', 'targz', 'cpiogz'];

export interface BuildRequest {
  distro: 'openwrt';
  version: string;
  version_code?: string;
  target: string;
  profile: string;
  packages: string[];
  diff_packages: false;
  filesystem?: string;
  client: string;
}

/** The body of POST /api/v1/build. The profile is board_name: the server maps it to its ImageBuilder profile. */
export function buildRequest(
  info: FirmwareInfo,
  version: string,
  packages: string[],
  opts: { versionCode?: string | null; client: string },
): BuildRequest {
  return {
    distro: 'openwrt',
    version,
    ...(opts.versionCode ? { version_code: opts.versionCode } : {}),
    target: info.target,
    profile: info.board,
    packages: [...packages].sort(),
    diff_packages: false,
    ...(FILESYSTEMS.includes(info.rootfs) ? { filesystem: info.rootfs } : {}),
    client: opts.client,
  };
}

export interface AsuImage {
  name: string;
  sha256: string;
  type: string;
  filesystem?: string;
}

export type BuildStatus =
  | { state: 'building'; hash: string; step: string; queuePosition?: number }
  | {
      state: 'done';
      hash: string;
      binDir: string;
      images: AsuImage[];
      versionNumber: string;
      versionCode: string;
    }
  | { state: 'failed'; status: number; detail: string; stdout?: string; stderr?: string };

/** `detail` is a string, or FastAPI's validation list ([{loc, msg}]), or anything else. */
export function serverDetail(body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d: { loc?: unknown[]; msg?: unknown }) =>
        [Array.isArray(d?.loc) ? d.loc.filter((l) => l !== 'body').join('.') : '', String(d?.msg ?? '')]
          .filter(Boolean)
          .join(': '),
      )
      .join('\n');
  }
  return detail === undefined ? '' : JSON.stringify(detail);
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

export function parseBuildResponse(r: AsuResponse): BuildStatus {
  const b = (r.body ?? {}) as Record<string, unknown>;
  const hash = typeof b.request_hash === 'string' ? b.request_hash : '';
  if (r.status === 202) {
    const step = String(b.imagebuilder_status ?? b.detail ?? 'init');
    const queue = typeof b.queue_position === 'number' ? b.queue_position : undefined;
    return { state: 'building', hash, step, ...(queue !== undefined ? { queuePosition: queue } : {}) };
  }
  if (r.status === 200 && Array.isArray(b.images)) {
    return {
      state: 'done',
      hash,
      binDir: String(b.bin_dir ?? hash),
      images: b.images as AsuImage[],
      versionNumber: String(b.version_number ?? ''),
      versionCode: String(b.version_code ?? ''),
    };
  }
  return {
    state: 'failed',
    status: r.status,
    detail: serverDetail(b) || `HTTP ${r.status}`,
    ...(text(b.stdout) ? { stdout: text(b.stdout) } : {}),
    ...(text(b.stderr) ? { stderr: text(b.stderr) } : {}),
  };
}

/** ImageBuilder steps, as luci-app-attendedsysupgrade weighs them; unknown ones keep the last value. */
const STEPS: Record<string, number> = {
  init: 0,
  queued: 0,
  started: 5,
  container_setup: 10,
  download_imagebuilder: 20,
  validate_revision: 20,
  validate_manifest: 30,
  unpack_imagebuilder: 40,
  calculate_packages_hash: 40,
  building_image: 50,
  signing_images: 95,
  done: 100,
};
export const stepProgress = (step: string): number | undefined => STEPS[step];

/** The image to flash, the way LuCI picks it from the build. */
export function selectAsuImage(images: AsuImage[], info: FirmwareInfo): AsuImage | null {
  const candidates = images.filter((i) => !info.rootfs || !i.filesystem || i.filesystem === info.rootfs);
  const efiCapable = /^(x86|armsr|loongarch)/.test(info.target);
  const wanted = (i: AsuImage) =>
    efiCapable
      ? i.type === (info.efi ? 'combined-efi' : 'combined')
      : i.type === 'sysupgrade' || i.type === 'combined';
  const hit = candidates.find(wanted);
  if (hit) return hit;
  // A single device-specific type used for both factory install and sysupgrade (bcm53xx 'trx').
  const rest = candidates.filter((i) => !i.type.includes('factory'));
  return rest.length && rest.every((i) => i.type === rest[0].type) ? rest[0] : null;
}

export const asuImageUrl = (binDir: string, name: string) => `${ASU_URL}/store/${binDir}/${name}`;

export class AsuError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly stdout?: string,
    readonly stderr?: string,
  ) {
    super(message);
    this.name = 'AsuError';
  }
}
export class AsuCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'AsuCancelled';
  }
}

export interface PollOptions {
  onUpdate(status: Extract<BuildStatus, { state: 'building' }>): void;
  isCancelled?(): boolean;
  intervalMs?: number;
  /** Give up after this long (default 20 minutes: the queue can be long after a release). */
  timeoutMs?: number;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

/** Posts the request, then polls GET /api/v1/build/{hash} while the server answers 202. */
export async function runAsuBuild(
  http: AsuHttp,
  request: BuildRequest,
  opts: PollOptions,
): Promise<Extract<BuildStatus, { state: 'done' }>> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.timeoutMs ?? 20 * 60_000);
  let status = parseBuildResponse(await http.post(`${ASU_URL}/api/v1/build`, request));
  for (;;) {
    if (status.state === 'done') return status;
    if (status.state === 'failed') throw new AsuError(status.status, status.detail, status.stdout, status.stderr);
    opts.onUpdate(status);
    if (!status.hash) throw new AsuError(0, 'no request_hash');
    if (now() > deadline) throw new AsuError(0, 'timeout');
    await sleep(opts.intervalMs ?? 5_000);
    if (opts.isCancelled?.()) throw new AsuCancelled();
    const hash = status.hash;
    const next = parseBuildResponse(await http.get(`${ASU_URL}/api/v1/build/${hash}`));
    status = next.state === 'building' && !next.hash ? { ...next, hash } : next;
  }
}

export interface AsuPlan {
  version: string;
  versionCode: string | null;
  /** Installed packages to carry over, before renames. */
  kept: string[];
  request: BuildRequest;
}

/** Everything needed before the build: the target's official revision and the package list after renames. */
export async function planAsuBuild(
  http: AsuHttp,
  info: FirmwareInfo,
  overview: AsuOverview,
  version: string,
  installed: PackageInfo[] | null,
  client: string,
): Promise<AsuPlan> {
  const kept = installed ? userPackages(installed) : [];
  const versionCode = await asuRevision(http, version, info.target);
  const changes = overview.branches[branchOf(version)]?.package_changes ?? [];
  const packages = versionCode ? applyPackageChanges(kept, changes, revisionCount(versionCode)) : kept;
  return { version, versionCode, kept, request: buildRequest(info, version, packages, { versionCode, client }) };
}

/** The router's installed packages, or null when its package manager can't be reached (no helper, no ACL). */
export async function readInstalledPackages(conn: RouterConnection): Promise<PackageInfo[] | null> {
  const env = await detectPackageEnv(conn);
  if ('unsupported' in env) return null;
  return listInstalled(conn, env);
}
