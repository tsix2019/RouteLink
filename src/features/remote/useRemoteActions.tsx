import { useState } from 'react';

import type { RouterConnection } from '@/api/connection/types';
import { useRemoteMutation } from '@/hooks/remote-queries';
import { useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { useToast } from '@/ui/Toast';

export interface RemoteAction<R = unknown> {
  run(conn: RouterConnection): Promise<R>;
  /** Toast after success; none when omitted. */
  done?: string;
  onDone?(result: R): void;
}

interface Pending extends RemoteAction {
  title: string;
  consequences: string[];
}

/**
 * Runs remote-access writes with a toast, and holds the confirmation for the ones that cut connectivity
 * (stopping a VPN, withdrawing routes, leaving a network): medium risk, marked disruptive.
 */
export function useRemoteActions() {
  const t = useT();
  const toast = useToast();
  const mutation = useRemoteMutation((conn, a: RemoteAction) => a.run(conn));
  const [pending, setPending] = useState<Pending | null>(null);

  const run = <R,>(a: RemoteAction<R>) =>
    mutation.mutate(a as RemoteAction, {
      onSuccess: (result) => {
        if (a.done) toast(a.done);
        a.onDone?.(result as R);
      },
      onError: (e) => toast(describeError(t, e).title, 'error'),
    });

  const ask = (a: Pending) => setPending(a);

  const confirm = (
    <RiskConfirm
      visible={!!pending}
      level="medium"
      disruptive
      title={pending?.title ?? ''}
      consequences={pending?.consequences ?? []}
      confirmLabel={t('common:confirm')}
      onConfirm={() => {
        const p = pending;
        setPending(null);
        if (p) run(p);
      }}
      onCancel={() => setPending(null)}
    />
  );

  return { busy: mutation.isPending, run, ask, confirm };
}

export type RemoteActions = ReturnType<typeof useRemoteActions>;
