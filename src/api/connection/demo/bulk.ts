import type { BulkTransfer } from '../types';

/**
 * The demo router's LAN: about 480 Mbit/s down, 320 Mbit/s up and 3 ms, like a phone near a Wi-Fi 6
 * router. The total rate is shared by however many transfers run at once and wobbles a little over time,
 * so the live curve looks like a real one. Runs in real (or Jest's fake) time.
 */

/** Bytes per demo "file" (a real run repeats an 85 KB one; the demo needs no request overhead). */
const FILE = 4_000_000;
/** One read every TICK ms, sized by the time that actually passed (timers are late on a busy phone). */
const TICK = 50;

function aborted(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

export interface DemoBulkOptions {
  downBps?: number;
  upBps?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function demoBulk(o: DemoBulkOptions = {}): BulkTransfer {
  const now = o.now ?? Date.now;
  const wait = o.wait ?? sleep;
  const down = o.downBps ?? 480e6;
  const up = o.upBps ?? 320e6;
  let downs = 0;
  let ups = 0;
  let probes = 0;
  // ±8 % over a few seconds, plus a faster ripple.
  const wobble = () => {
    const t = now() / 1000;
    return 1 + 0.08 * Math.sin(t * 1.3) + 0.03 * Math.sin(t * 7.1);
  };
  const check = (signal?: AbortSignal) => {
    if (signal?.aborted) throw aborted();
  };

  return {
    async probe(_path, signal) {
      check(signal);
      await wait(2 + (probes++ % 3));
      check(signal);
    },
    async download(_path, onBytes, signal) {
      check(signal);
      downs++;
      try {
        let last = now();
        for (let sent = 0; sent < FILE; ) {
          await wait(TICK);
          check(signal);
          const t = now();
          // A frozen clock (some tests) still moves data.
          const elapsed = t > last ? t - last : TICK;
          const n = Math.min(FILE - sent, Math.round((((down * wobble()) / downs) * elapsed) / 8000));
          last = t;
          sent += n;
          onBytes(n);
        }
      } finally {
        downs--;
      }
    },
    async upload(_target, data, signal) {
      check(signal);
      if (!data.length) return;
      ups++;
      try {
        await wait(((data.length * 8) / ((up * wobble()) / ups)) * 1000);
        check(signal);
      } finally {
        ups--;
      }
    },
  };
}
