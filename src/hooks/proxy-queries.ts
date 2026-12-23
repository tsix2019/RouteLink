import type { RouterConnection } from '@/api/connection/types';
import { detectedPlugins, PROXY_SERVICES, type ProxyPlugin } from '@/api/services/proxy';

import { useCapabilities, useRouterMutation, useRouterQuery } from './router-queries';

/** Proxy plugins (OpenClash, SSR Plus, Passwall): detection, status, nodes, configs and logs. */

export const proxyKey = (plugin?: ProxyPlugin) => (plugin ? ['proxy', plugin] : ['proxy']);

export function useProxyPlugins(): ProxyPlugin[] | undefined {
  const caps = useCapabilities();
  return caps.data ? detectedPlugins(caps.data) : undefined;
}

/** Init scripts run detached, so the state is polled until it settles. */
export const useProxyStatus = (plugin: ProxyPlugin, enabled = true) =>
  useRouterQuery([...proxyKey(plugin), 'status'], (conn) => PROXY_SERVICES[plugin].getStatus(conn), {
    refetchInterval: 5_000,
    enabled,
  });

export const useProxyNodes = (plugin: ProxyPlugin) =>
  useRouterQuery([...proxyKey(plugin), 'nodes'], (conn) => PROXY_SERVICES[plugin].listNodes(conn), {
    refetchInterval: 10_000,
  });

export const useProxyConfigs = (plugin: ProxyPlugin) =>
  useRouterQuery([...proxyKey(plugin), 'configs'], async (conn) => (await PROXY_SERVICES[plugin].listConfigs?.(conn)) ?? [], {
    enabled: !!PROXY_SERVICES[plugin].listConfigs,
  });

export const useProxyLog = (plugin: ProxyPlugin, enabled: boolean) =>
  useRouterQuery([...proxyKey(plugin), 'log'], (conn) => PROXY_SERVICES[plugin].getLog(conn), {
    refetchInterval: 5_000,
    enabled,
  });

/** Any write to a plugin; refreshes all of its queries. */
export const useProxyMutation = <A, R>(plugin: ProxyPlugin, fn: (conn: RouterConnection, args: A) => Promise<R>) =>
  useRouterMutation(fn, [proxyKey(plugin)]);
