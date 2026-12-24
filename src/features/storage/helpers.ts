import type { Capabilities, Feature } from '@/api/capabilities';
import { filesystemPackage, StorageError, type Partition } from '@/api/services/storage';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useInterfaces } from '@/hooks/router-queries';
import type { AppT } from '@/i18n';
import { describeError } from '@/ui/errorText';

/** Query keys the storage screens share. */
export const STORAGE_KEY = ['storage'] as const;
export const SAMBA_KEY = ['samba'] as const;

/** Errors from the storage service as a toast line; connection errors as everywhere else. */
export function storageErrorText(t: AppT, error: unknown, p?: Pick<Partition, 'fstype'>): string {
  if (!(error instanceof StorageError)) return describeError(t, error).title;
  const pkg = filesystemPackage(p?.fstype);
  if (error.code === 'mount-failed' && pkg) {
    return t('storage:error.mountFailedPackage', { package: pkg, fstype: p!.fstype! });
  }
  return t(`storage:error.${error.code}`, { detail: error.detail }).trim();
}

/** The address computers use for shares: the LAN address, else the address the app reaches the router at. */
export function useShareHost(): string {
  const { router } = useActiveRouter();
  const lan = useInterfaces().data?.find((i) => i.name === 'lan')?.ipv4[0]?.address;
  if (lan) return lan;
  try {
    return router ? new URL(router.baseUrl).hostname.replace(/^\[|\]$/g, '') : '';
  } catch {
    return '';
  }
}

export const missingPackages = (caps: Capabilities | undefined, feature: Feature): string[] | null => {
  const state = caps?.[feature];
  return state?.status === 'missing-package' ? state.packages : null;
};
