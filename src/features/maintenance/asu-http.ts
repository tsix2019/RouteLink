import { fetch } from 'expo/fetch';

import type { RouterConnection } from '@/api/connection/types';
import { ASU_URL, type AsuHttp, type AsuOverview, type AsuResponse, type BuildRequest } from '@/api/services/asu';

import { demoImage, sha256Hex } from './download';

/**
 * The phone's line to the Attended Sysupgrade server: public HTTPS with system trust (not the router's HTTP
 * module). The demo router gets a simulated server that queues, builds for a few seconds and hands out the
 * demo image.
 */

const TIMEOUT_MS = 30_000;

async function send(url: string, init: { method: string; body?: string }): Promise<AsuResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: controller.signal,
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { detail: text.slice(0, 500) };
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

export const liveAsuHttp: AsuHttp = {
  get: (url) => send(url, { method: 'GET' }),
  post: (url, body) => send(url, { method: 'POST', body: JSON.stringify(body) }),
};

// ---- demo ----

/** Matches the demo router (OpenWrt One, 24.10.8) and demoFetchJson's catalogue. */
const DEMO_OVERVIEW: AsuOverview = {
  latest: ['25.12.5', '24.10.8'],
  branches: {
    '25.12': {
      versions: ['25.12.5', '25.12.4', '25.12.0'],
      targets: { 'mediatek/filogic': 'aarch64_cortex-a53' },
      package_changes: [
        { source: 'luci-app-opkg', target: 'luci-app-package-manager', revision: 27897 },
        { source: 'opkg', target: 'apk-mbedtls', revision: 28056 },
      ],
    },
    '24.10': { versions: ['24.10.8', '24.10.7'], targets: { 'mediatek/filogic': 'aarch64_cortex-a53' } },
  },
};
const DEMO_REVISIONS: Record<string, string> = { '24.10.8': 'r29233-443ec4032a', '25.12.5': 'r31000-5a8c3a2e1f' };
const DEMO_STEPS = [
  { detail: 'queued', queue_position: 2 },
  { detail: 'queued', queue_position: 1 },
  { imagebuilder_status: 'container_setup' },
  { imagebuilder_status: 'validate_manifest' },
  { imagebuilder_status: 'building_image' },
  { imagebuilder_status: 'building_image' },
  { imagebuilder_status: 'signing_images' },
];
/** A package the demo server cannot find, to show what a failed build looks like. */
export const DEMO_BROKEN_PACKAGE = 'kmod-demo-unavailable';

export function demoAsuHttp(): AsuHttp {
  let request: BuildRequest | null = null;
  let polls = 0;
  const hash = 'demo0a1b2c3d4e5f';
  const answer = async (): Promise<AsuResponse> => {
    if (!request) return { status: 404, body: { detail: 'could not find provided request hash' } };
    if (request.packages.includes(DEMO_BROKEN_PACKAGE) && polls >= 3) {
      return {
        status: 500,
        body: {
          detail: 'Error: Impossible package selection',
          stdout: `ERROR: unable to select packages:\n  ${DEMO_BROKEN_PACKAGE} (no such package):\n    required by: world[${DEMO_BROKEN_PACKAGE}]`,
          request_hash: hash,
        },
      };
    }
    const step = DEMO_STEPS[polls];
    if (step) return { status: 202, body: { status: 202, request_hash: hash, ...step } };
    const name = `openwrt-${request.version}-mediatek-filogic-openwrt_one-squashfs-sysupgrade.itb`;
    return {
      status: 200,
      body: {
        request_hash: hash,
        bin_dir: hash,
        version_number: request.version,
        version_code: DEMO_REVISIONS[request.version] ?? '',
        images: [
          { name, type: 'sysupgrade', filesystem: 'squashfs', sha256: await sha256Hex(demoImage()) },
          { name: name.replace('sysupgrade', 'factory'), type: 'factory', filesystem: 'squashfs', sha256: '00' },
        ],
      },
    };
  };
  return {
    get: async (url) => {
      await new Promise((r) => setTimeout(r, 120));
      if (url === `${ASU_URL}/api/v1/overview`) return { status: 200, body: DEMO_OVERVIEW };
      const rev = /\/api\/v1\/revision\/([^/]+)\/mediatek\/filogic$/.exec(url)?.[1];
      if (rev) {
        return DEMO_REVISIONS[rev]
          ? { status: 200, body: { revision: DEMO_REVISIONS[rev] } }
          : { status: 404, body: { detail: 'not found' } };
      }
      if (url === `${ASU_URL}/api/v1/build/${hash}`) {
        polls += 1;
        return answer();
      }
      return { status: 404, body: { detail: 'Not Found' } };
    },
    post: async (url, body) => {
      await new Promise((r) => setTimeout(r, 200));
      if (url !== `${ASU_URL}/api/v1/build`) return { status: 404, body: { detail: 'Not Found' } };
      request = body as BuildRequest;
      polls = 0;
      return answer();
    },
  };
}

/** Polling interval: the real server is asked every 5 s, the simulated one faster. */
export const asuSource = (conn: RouterConnection | null) =>
  conn?.kind === 'demo' ? { http: demoAsuHttp(), intervalMs: 800 } : { http: liveAsuHttp, intervalMs: 5_000 };
