import type { AgentEvent, AgentEventType } from '@/api/services/agent';
import { formatBytes } from '@/utils/format';

/** Event types of the plugin's traffic anomaly detection (plugin 1.2.0, capability `anomaly`). */
export const ANOMALY_TYPES = ['traffic_spike', 'upload_high', 'conns_high'] as const satisfies readonly AgentEventType[];
export type AnomalyType = (typeof ANOMALY_TYPES)[number];

export const isAnomalyType = (type: string): type is AnomalyType => (ANOMALY_TYPES as readonly string[]).includes(type);

/** What a screen shows for an anomaly event: i18n keys plus their values. */
export interface AnomalyLine {
  type: AnomalyType;
  /** "Traffic spike" */
  title: `traffic:anomaly.kind.${AnomalyType}`;
  /** "1.2 GB in 15 minutes, far above its usual" */
  detail: `traffic:anomaly.detail.${AnomalyType}`;
  vars: { amount: string };
  severe: boolean;
}

export function anomalyLine(e: AgentEvent): AnomalyLine | undefined {
  if (!isAnomalyType(e.type)) return undefined;
  const value = e.value ?? 0;
  return {
    type: e.type,
    title: `traffic:anomaly.kind.${e.type}`,
    detail: `traffic:anomaly.detail.${e.type}`,
    vars: { amount: e.type === 'conns_high' ? String(value) : formatBytes(value) },
    severe: e.severe === true,
  };
}
