import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { LanSpeedResult } from '@/features/diagnostics/lan-speed';
import type { SpeedResult } from '@/features/diagnostics/speed';

import { kvStorage } from './storage';

/** DG-4: phone speed tests (the router keeps its own) and the contracted bandwidth, per router. */
interface SpeedtestState {
  history: Record<string, SpeedResult[]>;
  /** Phone ↔ router (LAN) tests; missing in state saved before they existed, hence the default. */
  lan: Record<string, LanSpeedResult[]>;
  /** Mbit/s the user pays for; compared against only when set. */
  contract: Record<string, { downMbps?: number; upMbps?: number }>;
  add(routerId: string, result: SpeedResult): void;
  addLan(routerId: string, result: LanSpeedResult): void;
  setContract(routerId: string, contract: { downMbps?: number; upMbps?: number } | null): void;
}

const KEEP = 50;

export const useSpeedtests = create<SpeedtestState>()(
  persist(
    (set) => ({
      history: {},
      lan: {},
      contract: {},
      add: (routerId, result) =>
        set((s) => ({
          history: { ...s.history, [routerId]: [result, ...(s.history[routerId] ?? [])].slice(0, KEEP) },
        })),
      addLan: (routerId, result) =>
        set((s) => ({
          lan: { ...s.lan, [routerId]: [result, ...(s.lan[routerId] ?? [])].slice(0, KEEP) },
        })),
      setContract: (routerId, contract) =>
        set((s) => {
          const next = { ...s.contract };
          if (contract) next[routerId] = contract;
          else delete next[routerId];
          return { contract: next };
        }),
    }),
    { name: 'routelink.speedtests', version: 1, storage: kvStorage },
  ),
);
