import { useState } from 'react';

import type { RouterConnection } from '@/api/connection/types';
import { PROXY_SERVICES, type ProxyPlugin } from '@/api/services/proxy';
import { useProxyMutation } from '@/hooks/proxy-queries';
import { useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { useToast } from '@/ui/Toast';

import { pluginName } from './present';

interface Action {
  run(conn: RouterConnection): Promise<unknown>;
  done: string;
}

interface Pending extends Action {
  title: string;
  consequence: string;
}

/**
 * The actions shared by the list card and the detail screen. Turning a plugin off and restarting it cut
 * proxied traffic, so they ask first (medium risk); switching it on, the mode or the node do not.
 */
export function useProxyActions(plugin: ProxyPlugin) {
  const t = useT();
  const toast = useToast();
  const service = PROXY_SERVICES[plugin];
  const name = pluginName(t, plugin);
  const mutation = useProxyMutation(plugin, (conn, a: Action) => a.run(conn));
  const [pending, setPending] = useState<Pending | null>(null);

  const run = (a: Action) =>
    mutation.mutate(a, {
      onSuccess: () => toast(a.done),
      onError: (e) => toast(describeError(t, e).title, 'error'),
    });

  const setEnabled = (on: boolean) => {
    const action = { run: (conn: RouterConnection) => service.setEnabled(conn, on), done: t('proxy:applied') };
    if (on) run(action);
    else setPending({ ...action, title: t('proxy:confirmOff', { name }), consequence: t('proxy:consequenceOff') });
  };

  const restart = () =>
    setPending({
      run: (conn) => service.restart(conn),
      done: t('proxy:restartStarted'),
      title: t('proxy:confirmRestart', { name }),
      consequence: t('proxy:consequenceRestart'),
    });

  const updateSubscription = () =>
    run({ run: (conn) => service.updateSubscription(conn), done: t('proxy:subscriptionStarted') });

  const confirm = (
    <RiskConfirm
      visible={!!pending}
      level="medium"
      disruptive
      title={pending?.title ?? ''}
      consequences={pending ? [pending.consequence] : []}
      confirmLabel={t('common:confirm')}
      onConfirm={() => {
        const p = pending;
        setPending(null);
        if (p) run(p);
      }}
      onCancel={() => setPending(null)}
    />
  );

  return { busy: mutation.isPending, run, setEnabled, restart, updateSubscription, confirm };
}
