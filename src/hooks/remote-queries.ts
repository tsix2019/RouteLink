import type { RouterConnection } from '@/api/connection/types';
import { getTailscale, getZerotier } from '@/api/services/remote';

import { useRouterMutation, useRouterQuery } from './router-queries';

/** Remote access (Tailscale, ZeroTier): status, polled while the screen is open (logins and joins settle). */

export const remoteKey = (vpn?: 'tailscale' | 'zerotier') => (vpn ? ['remote', vpn] : ['remote']);

export const useTailscale = (enabled: boolean) =>
  useRouterQuery(remoteKey('tailscale'), getTailscale, { refetchInterval: 5_000, enabled });

export const useZerotier = (enabled: boolean) =>
  useRouterQuery(remoteKey('zerotier'), getZerotier, { refetchInterval: 5_000, enabled });

/** Any remote-access write; refreshes both VPNs' status. */
export const useRemoteMutation = <A, R>(fn: (conn: RouterConnection, args: A) => Promise<R>) =>
  useRouterMutation(fn, [remoteKey()]);
