import { DEMO_ROUTER_ID } from '@/api/connection/demo/connection';
import { demoBackup } from '@/api/connection/demo/maintenance';
import { createDemoState, type DemoState } from '@/api/connection/demo/state';

import type { BackupReason } from './retention';
import { listHistory, saveToHistory } from './store';

const HOUR = 3600_000;

/** Older demo configurations: each differs a little from today's, so comparisons have something to show. */
const PAST: { ageMs: number; reason: BackupReason; edit(s: DemoState): void }[] = [
  {
    ageMs: 9 * 24 * HOUR,
    reason: 'weekly',
    edit: (s) => {
      delete s.uci.firewall?.cfg_fwd;
      if (s.uci.dhcp?.lan) s.uci.dhcp.lan.leasetime = '24h';
      if (s.uci.wireless?.radio1) s.uci.wireless.radio1.channel = '149';
    },
  },
  {
    ageMs: 2 * 24 * HOUR,
    reason: 'before-change',
    edit: (s) => {
      if (s.uci.wireless?.radio1) s.uci.wireless.radio1.channel = '149';
    },
  },
  {
    ageMs: 5 * HOUR,
    reason: 'manual',
    edit: (s) => {
      if (s.uci.wireless?.radio0) s.uci.wireless.radio0.txpower = '17';
    },
  },
];

let seeded = false;

/** Demo mode: a history to look at the first time it is opened in this run of the app. */
export function seedDemoHistory(keep: number, now = Date.now()): void {
  if (seeded) return;
  seeded = true;
  if (listHistory(DEMO_ROUTER_ID).length) return;
  for (const past of PAST) {
    const state = createDemoState(2026, now - past.ageMs);
    past.edit(state);
    saveToHistory(DEMO_ROUTER_ID, demoBackup(state, now - past.ageMs), past.reason, keep, now - past.ageMs);
  }
}
