import { useEffect, useState } from 'react';

import type { RouterConnection } from '@/api/connection/types';
import { detectedPlugins, type ProxyPlugin } from '@/api/services/proxy';
import { collectReach, type ReachAgent, type ReachFacts } from '@/api/services/reach';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useAgentStatus } from '@/hooks/agent-queries';
import { useCapabilities } from '@/hooks/router-queries';

import { diagnoseReach, type ReachDiagnosis } from './reach';

export interface ReachTarget {
  mac: string;
  host: string;
}

interface Run {
  round: number;
  target: ReachTarget;
  conn: RouterConnection;
  facts?: ReachFacts;
  diagnosis?: ReachDiagnosis;
  error?: unknown;
  finishedAt: number;
}

export interface ReachRun {
  facts?: ReachFacts;
  diagnosis?: ReachDiagnosis;
  error?: unknown;
  finishedAt?: number;
  /** A target is set and its result has not come yet. */
  running: boolean;
  rerun(): void;
}

/**
 * Runs the site access check (design D) for `target` once the plugin status and the capabilities are
 * known, and again on `rerun`. A run superseded by another target, round or router is dropped.
 */
export function useReach(target: ReachTarget | null): ReachRun {
  const { connection } = useActiveRouter();
  const status = useAgentStatus();
  const caps = useCapabilities();
  const [round, setRound] = useState(0);
  const [run, setRun] = useState<Run | null>(null);
  const info = status.data?.state === 'ok' ? status.data.info : null;
  // Keyed on what the check reads: every status refetch brings a new object (storage, last commit, live
  // lease), which must not restart a running check.
  const agentKey = info
    ? JSON.stringify({ modules: info.modules, capabilities: info.capabilities, dnsEnabled: info.dnsEnabled })
    : null;
  const agentKnown = status.data !== undefined || status.isError;
  // A router whose capabilities cannot be read is checked without proxies.
  const proxies = caps.data ? detectedPlugins(caps.data).join(',') : caps.isError ? '' : undefined;

  useEffect(() => {
    if (!target || !connection || !agentKnown || proxies === undefined) return;
    let alive = true;
    const plugins = (proxies ? proxies.split(',') : []) as ProxyPlugin[];
    const finish = (r: Pick<Run, 'facts' | 'diagnosis' | 'error'>) => {
      if (alive) setRun({ round, target, conn: connection, finishedAt: Date.now(), ...r });
    };
    const agent = agentKey ? (JSON.parse(agentKey) as ReachAgent) : null;
    collectReach(connection, { mac: target.mac, host: target.host, agent, proxies: plugins })
      .then((facts) => finish({ facts, diagnosis: diagnoseReach(facts) }))
      .catch((error: unknown) => finish({ error }));
    return () => {
      alive = false;
    };
  }, [round, target, connection, agentKey, agentKnown, proxies]);

  const current = run && run.round === round && run.target === target && run.conn === connection ? run : null;
  return {
    facts: current?.facts,
    diagnosis: current?.diagnosis,
    error: current?.error,
    finishedAt: current?.finishedAt,
    running: !!target && !current,
    rerun: () => setRound((r) => r + 1),
  };
}
