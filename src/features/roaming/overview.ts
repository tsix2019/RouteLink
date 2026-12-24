import type { Band, Client } from '@/api/services/clients';
import type { RoamingStatus, SteeringName } from '@/api/services/roaming';
import { spanOf, widthOfHtmode } from '@/features/wifi-tools/channel';

import type { RouterRoaming, SsidGroup } from './consistency';

/**
 * The network group's access points side by side: channel, load and the clients on each radio, and what
 * could be better (channels that collide, weak clients, one AP doing all the work). Pure.
 */

/** Below this a client is better served by another AP, or by moving this one. */
export const WEAK_SIGNAL = -75;

export interface ApClient {
  mac: string;
  name: string;
  signal?: number;
}

export interface ApRadio {
  /** "<routerId>/<radio>" */
  key: string;
  routerId: string;
  routerName: string;
  radio: string;
  band: Band;
  channel: number;
  width: number;
  disabled: boolean;
  clients: ApClient[];
  /** Mean dBm of the clients that report one. */
  avgSignal?: number;
  weak: number;
}

/** Each wireless client on the radio of the router it is associated with (weakest first). */
export function apRadios(routers: readonly RouterRoaming[], clients: readonly Client[], activeId: string): ApRadio[] {
  const out: ApRadio[] = [];
  for (const r of routers) {
    for (const radio of r.status?.radios ?? []) {
      const ifnames = new Set(radio.ifnames);
      const list = clients
        .filter((c) => c.online && c.wifi && ifnames.has(c.wifi.ifname) && (c.ap?.routerId ?? activeId) === r.routerId)
        .filter((c) => !c.ap?.stale)
        .map((c) => ({ mac: c.mac, name: c.name, signal: c.wifi!.signal || undefined }))
        .sort((a, b) => (a.signal ?? 0) - (b.signal ?? 0));
      const signals = list.flatMap((c) => (c.signal !== undefined ? [c.signal] : []));
      out.push({
        key: `${r.routerId}/${radio.name}`,
        routerId: r.routerId,
        routerName: r.name,
        radio: radio.name,
        band: radio.band,
        channel: radio.channel,
        width: widthOfHtmode(radio.htmode),
        disabled: radio.disabled,
        clients: list,
        avgSignal: signals.length ? Math.round(signals.reduce((a, b) => a + b, 0) / signals.length) : undefined,
        weak: signals.filter((s) => s < WEAK_SIGNAL).length,
      });
    }
  }
  return out;
}

export type Suggestion =
  /** Two APs on the very same channel: they take turns for airtime. */
  | { kind: 'same-channel'; band: Band; channel: number; aps: string[] }
  /** Different but overlapping channels: they interfere without coordinating (worse than the same one). */
  | { kind: 'overlap'; band: Band; aps: [string, string]; channels: [number, number] }
  | { kind: 'weak-clients'; ap: string; count: number }
  | { kind: 'unbalanced'; busy: string; idle: string; busyCount: number; idleCount: number }
  | { kind: 'roaming-mismatch'; ssid: string }
  | { kind: 'enable-fast-roaming'; ssid: string }
  /** Several APs and weak clients, but nothing steers clients to a better AP. */
  | { kind: 'add-steering' }
  | { kind: 'steering-conflict'; names: SteeringName[] };

const label = (r: ApRadio) => r.routerName;

/** Overlapping radios of different routers on one band, grouped by exact channel first. */
function channelSuggestions(radios: ApRadio[]): Suggestion[] {
  const out: Suggestion[] = [];
  const active = radios.filter((r) => !r.disabled && r.channel > 0);
  const done = new Set<string>();
  for (const band of ['2.4G', '5G', '6G'] as Band[]) {
    const list = active.filter((r) => r.band === band);
    const byChannel = new Map<number, ApRadio[]>();
    for (const r of list) byChannel.set(r.channel, [...(byChannel.get(r.channel) ?? []), r]);
    for (const [channel, same] of byChannel) {
      const routers = new Set(same.map((r) => r.routerId));
      if (routers.size < 2) continue;
      same.forEach((r) => done.add(r.key));
      out.push({ kind: 'same-channel', band, channel, aps: [...new Set(same.map(label))] });
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.routerId === b.routerId || a.channel === b.channel) continue;
        const sa = spanOf(band, a.channel, a.width);
        const sb = spanOf(band, b.channel, b.width);
        if (Math.min(sa.high, sb.high) - Math.max(sa.low, sb.low) <= 0) continue;
        out.push({ kind: 'overlap', band, aps: [label(a), label(b)], channels: [a.channel, b.channel] });
      }
    }
  }
  return out;
}

export function suggestions(
  routers: readonly RouterRoaming[],
  radios: ApRadio[],
  groups: readonly SsidGroup[],
): Suggestion[] {
  const out: Suggestion[] = channelSuggestions(radios);
  const multi = new Set(radios.map((r) => r.routerId)).size > 1;

  for (const r of radios) if (r.weak > 0) out.push({ kind: 'weak-clients', ap: `${r.routerName} · ${r.band}`, count: r.weak });

  if (multi) {
    const perRouter = new Map<string, { name: string; count: number }>();
    for (const r of radios) {
      const e = perRouter.get(r.routerId) ?? { name: r.routerName, count: 0 };
      e.count += r.clients.length;
      perRouter.set(r.routerId, e);
    }
    const sorted = [...perRouter.values()].sort((a, b) => b.count - a.count);
    const busy = sorted[0];
    const idle = sorted[sorted.length - 1];
    if (busy.count >= 6 && busy.count >= 3 * Math.max(1, idle.count))
      out.push({ kind: 'unbalanced', busy: busy.name, idle: idle.name, busyCount: busy.count, idleCount: idle.count });
  }

  for (const g of groups) {
    if (g.routers < 2) continue;
    if (g.issues.some((i) => i !== 'ft-unsupported')) out.push({ kind: 'roaming-mismatch', ssid: g.ssid });
    else if (g.ft === 'off' && !g.issues.includes('ft-unsupported')) out.push({ kind: 'enable-fast-roaming', ssid: g.ssid });
  }

  const statuses = routers.flatMap((r) => (r.status ? [r.status] : []));
  const running = new Set(statuses.flatMap((s: RoamingStatus) => s.steering.filter((d) => d.running).map((d) => d.name)));
  if (running.size > 1) out.push({ kind: 'steering-conflict', names: [...running].sort() });
  else if (multi && !running.size && radios.some((r) => r.weak > 0)) out.push({ kind: 'add-steering' });
  return out;
}
