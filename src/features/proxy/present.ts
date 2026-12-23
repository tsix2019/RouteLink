import type { ProxyNode, ProxyPlugin, ProxyStatus } from '@/api/services/proxy';
import type { AppT } from '@/i18n';
import type { Status } from '@/ui/Status';

export type RunState = 'running' | 'starting' | 'stopping' | 'off' | 'unknown';

/** Enabled vs running: init scripts run detached, so the two disagree for a moment after a change. */
export function runState(s: Pick<ProxyStatus, 'enabled' | 'running'>): RunState {
  if (s.running === undefined) return s.enabled ? 'unknown' : 'off';
  if (s.running) return s.enabled ? 'running' : 'stopping';
  return s.enabled ? 'starting' : 'off';
}

export const runDot = (state: RunState): Status =>
  state === 'running' ? 'online' : state === 'off' ? 'offline' : state === 'unknown' ? 'unknown' : 'warning';

export const pluginName = (t: AppT, plugin: ProxyPlugin) => t(`proxy:plugin.${plugin}`);

export function modeLabel(t: AppT, plugin: ProxyPlugin, mode: string | undefined): string {
  if (!mode) return t('proxy:modeUnknown');
  return t(`proxy:modes.${plugin}.${mode}` as 'proxy:modes.openclash.rule', { defaultValue: mode });
}

export function delayLabel(t: AppT, delay: number | null | undefined): string | undefined {
  if (delay === undefined) return undefined;
  return delay === null ? t('proxy:timeout') : t('proxy:latency', { ms: delay });
}

/** Type and, if the user wants to see it, the server. */
export function nodeSubtitle(node: ProxyNode, showHost: boolean): string | undefined {
  const parts = [node.type, showHost && node.host ? `${node.host}${node.port ? `:${node.port}` : ''}` : null];
  return parts.filter(Boolean).join(' · ') || undefined;
}
