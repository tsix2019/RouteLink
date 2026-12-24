import { bytesFor } from './agent';
import { DAY, TZ_OFFSET } from './presence';
import type { DemoState } from './state';

/**
 * nlbwmon and vnstat on the demo router, for traffic reports without the plugin. They are only there once
 * their package is installed on the packages page; the numbers come from the plugin's traffic model.
 */

type Result = { code: number; stdout?: string; stderr?: string };

const installed = (s: DemoState, name: string) => s.packages.installed.has(name);

/** Router-local calendar date (the demo router is on UTC+8). */
const local = (t: number) => new Date((t + TZ_OFFSET) * 1000);
const fromLocal = (y: number, m: number, d: number) => Date.UTC(y, m, d) / 1000 - TZ_OFFSET;
const iso = (t: number) => local(t).toISOString().slice(0, 10);

/** nlbwmon commits monthly, on the 1st: its periods since the demo data starts. */
function periods(s: DemoState, now: number): number[] {
  const first = local(s.agent.dataSince);
  const out: number[] = [];
  for (let k = 0; ; k++) {
    const t = fromLocal(first.getUTCFullYear(), first.getUTCMonth() + k, 1);
    if (t > now) return out;
    out.push(t);
  }
}

function nlbw(s: DemoState, args: string[], nowMs: number): Result {
  if (!installed(s, 'nlbwmon')) return { code: 1, stderr: 'nlbw: not found' };
  const now = Math.floor(nowMs / 1000);
  const ctx = { state: s, now };
  const all = periods(s, now);
  if (args[0] === 'periods') return { code: 0, stdout: JSON.stringify({ periods: all.map(iso) }) };
  if (args[0] !== 'download') return { code: 1, stderr: 'unsupported' };
  const date = args[args.indexOf('-t') + 1];
  const start = all.find((t) => iso(t) === date) ?? all[all.length - 1];
  const d = local(start);
  const end = fromLocal(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  const data = s.devices.flatMap((dev, i) => {
    const b = bytesFor(ctx, i, 'internet', start, end);
    return b && b[0] + b[1] > 0 ? [[dev.mac.toLowerCase(), 40 + i * 7, b[0], Math.round(b[0] / 1400), b[1], Math.round(b[1] / 900)]] : [];
  });
  return {
    code: 0,
    stdout: JSON.stringify({ columns: ['mac', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts'], data }),
  };
}

function vnstat(s: DemoState, args: string[], nowMs: number): Result {
  if (!installed(s, 'vnstat2')) return { code: 1, stderr: 'vnstat: not found' };
  const now = Math.floor(nowMs / 1000);
  const ctx = { state: s, now };
  const monthly = args[1] === 'm';
  const limit = Number(args[2]) || (monthly ? 12 : 30);
  const today = local(now);
  const rows: { date: { year: number; month: number; day?: number }; rx: number; tx: number }[] = [];
  for (let k = limit - 1; k >= 0; k--) {
    const start = monthly
      ? fromLocal(today.getUTCFullYear(), today.getUTCMonth() - k, 1)
      : fromLocal(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - k);
    const end = monthly ? fromLocal(local(start).getUTCFullYear(), local(start).getUTCMonth() + 1, 1) : start + DAY;
    const b = bytesFor(ctx, 'wan', 'wan', start, end);
    if (!b) continue;
    const d = local(start);
    const date = monthly
      ? { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }
      : { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    rows.push({ date, rx: b[0], tx: b[1] });
  }
  const total = rows.reduce((t, r) => ({ rx: t.rx + r.rx, tx: t.tx + r.tx }), { rx: 0, tx: 0 });
  return {
    code: 0,
    stdout: JSON.stringify({
      vnstatversion: '2.12',
      jsonversion: '2',
      interfaces: [{ name: 'wan', alias: '', traffic: { total, [monthly ? 'month' : 'day']: rows } }],
    }),
  };
}

export const reportCommands: Record<string, (s: DemoState, args: string[], now: number) => Result> = {
  '/usr/libexec/nlbwmon-action': nlbw,
  '/usr/bin/vnstat': vnstat,
};
