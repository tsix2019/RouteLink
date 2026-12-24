import type { RouterConnection } from '@/api/connection/types';
import { lanDownload, lanProbe, lanUpload, lanUploadCleanup, lanUploadTarget } from '@/api/services/lan-speed';

import { latencyStats, measure, type MeasureHooks } from './speed';

/**
 * Phone ↔ router speed test (the LAN leg: Wi-Fi or cable to the router), next to the internet test. Compared
 * with the phone's internet result it tells whether the Wi-Fi or the broadband is the bottleneck.
 */

export interface LanSpeedResult {
  ts: number;
  latencyMs: number | null;
  jitterMs: number | null;
  /** bits per second, averaged after the warm-up */
  downBps: number | null;
  upBps: number | null;
  downPeakBps: number | null;
  upPeakBps: number | null;
  /** This login may not write the upload file: only the download was measured. */
  uploadSkipped?: boolean;
  error?: string;
}

export interface LanSpeedOptions extends MeasureHooks {
  /** Per direction */
  durationMs?: number;
  /** uhttpd serves three requests at a time by default (`max_requests`). */
  downStreams?: number;
  upStreams?: number;
  /** Bytes per upload request; the router holds about one per stream in RAM. */
  chunkBytes?: number;
  now?: () => number;
}

export const LAN_DURATION_MS = 8_000;
const CHUNK = 2 << 20;

export async function runLanSpeedtest(conn: RouterConnection, o: LanSpeedOptions = {}): Promise<LanSpeedResult> {
  const now = o.now ?? Date.now;
  const duration = o.durationMs ?? LAN_DURATION_MS;
  const result: LanSpeedResult = {
    ts: Math.floor(now() / 1000),
    latencyMs: null,
    jitterMs: null,
    downBps: null,
    upBps: null,
    downPeakBps: null,
    upPeakBps: null,
  };
  let target: string | null = null;
  try {
    const rtts: number[] = [];
    for (let i = 0; i < 10 && !o.signal?.aborted; i++) {
      const t0 = now();
      await lanProbe(conn, o.signal);
      rtts.push(now() - t0);
      o.onProgress?.('latency', (i + 1) / 10);
    }
    const stats = latencyStats(rtts.slice(1)); // the first one opens the connection
    result.latencyMs = stats?.latencyMs ?? null;
    result.jitterMs = stats?.jitterMs ?? null;

    const down = await measure(
      { now },
      duration,
      o,
      'download',
      async (until, add, signal) => {
        while (now() < until && !signal.aborted) await lanDownload(conn, add, signal);
      },
      o.downStreams ?? 3,
    );
    result.downBps = down.bps;
    result.downPeakBps = down.peakBps;

    if (o.signal?.aborted) return result;
    target = await lanUploadTarget(conn);
    if (!target) {
      result.uploadSkipped = true;
      return result;
    }
    const body = new Uint8Array(o.chunkBytes ?? CHUNK);
    for (let i = 0; i < body.length; i += 4096) body[i] = (i * 31) & 0xff;
    const uploadTo = target;
    const up = await measure(
      { now },
      duration,
      o,
      'upload',
      async (until, add, signal) => {
        while (now() < until && !signal.aborted) {
          await lanUpload(conn, uploadTo, body, signal);
          add(body.byteLength);
        }
      },
      o.upStreams ?? 2,
    );
    result.upBps = up.bps;
    result.upPeakBps = up.peakBps;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (target) await lanUploadCleanup(conn, target).catch(() => undefined);
  }
  return result;
}

export type LanVerdict = 'wifi' | 'broadband' | 'router';

/**
 * The phone's internet download against its LAN download. Internet close to the LAN rate: the internet test
 * already filled the local link, so the Wi-Fi is the limit. Well below: the broadband is. Clearly above:
 * the LAN figure was held back by the router's own web server (slow CPU), so the Wi-Fi is not the limit.
 */
export function compareLanWan(lanBps: number, wanBps: number): LanVerdict {
  if (wanBps > lanBps * 1.1) return 'router';
  return wanBps >= lanBps * 0.75 ? 'wifi' : 'broadband';
}
