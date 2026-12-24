import type { TailscaleState, ZerotierNetworkStatus, ZerotierStatus } from '@/api/services/remote';
import type { Status } from '@/ui/Status';

export const tailscaleDot = (state: TailscaleState | undefined): Status =>
  state === 'running'
    ? 'online'
    : state === 'daemon-stopped' || state === 'off'
      ? 'offline'
      : state === 'unknown' || !state
        ? 'unknown'
        : 'warning';

export type ZerotierState = 'running' | 'offline' | 'starting' | 'off' | 'stopping' | 'unknown';

/** The uci switch vs the daemon: the init script runs a moment after a change. */
export function zerotierState(s: Pick<ZerotierStatus, 'enabled' | 'running' | 'online'>): ZerotierState {
  if (s.running === undefined) return s.enabled ? 'unknown' : 'off';
  if (!s.running) return s.enabled ? 'starting' : 'off';
  if (!s.enabled) return 'stopping';
  return s.online === false ? 'offline' : 'running';
}

export const zerotierDot = (state: ZerotierState): Status =>
  state === 'running' ? 'online' : state === 'off' ? 'offline' : state === 'unknown' ? 'unknown' : 'warning';

export const networkDot = (status: ZerotierNetworkStatus): Status =>
  status === 'ok' ? 'online' : status === 'pending' || status === 'requesting' ? 'warning' : status === 'unknown' ? 'unknown' : 'offline';
