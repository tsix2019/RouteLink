import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { isAvailable } from '@/api/capabilities';
import type { RouterConnection } from '@/api/connection/types';
import {
  getSamba,
  saveSamba,
  setSambaEnabled,
  shareAddresses,
  sharesOn,
  validWorkgroup,
  workgroupChanges,
  type SambaShare,
  type SambaState,
} from '@/api/services/samba';
import {
  defaultTarget,
  getStorage,
  mountPartition,
  safeRemove,
  shareableMounts,
  unmount,
  type Disk,
  type Partition,
} from '@/api/services/storage';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { missingPackages, SAMBA_KEY, STORAGE_KEY, storageErrorText, useShareHost } from '@/features/storage/helpers';
import { useCapabilities, useRouterMutation, useRouterQuery } from '@/hooks/router-queries';
import { useT, type AppT } from '@/i18n';
import { ActionSheet } from '@/ui/ActionSheet';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { PromptSheet } from '@/ui/PromptSheet';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { Screen } from '@/ui/Screen';
import { StatusDot } from '@/ui/Status';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatBytes } from '@/utils/format';

type Pending = {
  title: string;
  consequences: string[];
  confirmLabel: string;
  run(conn: RouterConnection): Promise<void>;
  done: string;
  /** For the error text (filesystem driver hints). */
  partition?: Partition;
};

const mountHref = (p: Partition) => `/more/edit/mount?dev=${encodeURIComponent(p.dev)}` as const;
const shareHref = (section?: string) =>
  `/more/edit/share${section ? `?section=${encodeURIComponent(section)}` : ''}` as const;

function partitionLines(t: AppT, p: Partition): string {
  const first = [
    p.fstype,
    formatBytes(p.size),
    p.mount ? t('storage:mountedAt', { path: p.mount }) : t('storage:notMounted'),
  ];
  const lines = [first.filter(Boolean).join(' · ')];
  if (p.used !== undefined && p.avail !== undefined) {
    lines.push(t('storage:usage', { used: formatBytes(p.used), avail: formatBytes(p.avail) }));
  }
  if (p.system) lines.push(t('storage:systemPartition'));
  else if (p.swap) lines.push(t('storage:swapPartition'));
  else if (p.fstab?.enabled) lines.push(t('storage:autoMountOn'));
  return lines.join('\n');
}

function permissionLine(t: AppT, s: SambaShare): string {
  return [
    s.readOnly ? t('storage:samba.readOnly') : t('storage:samba.readWrite'),
    s.guest ? t('storage:samba.guest') : null,
    s.users.length
      ? t('storage:samba.users', { users: s.users.join(', ') })
      : s.guest
        ? null
        : t('storage:samba.allUsers'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** USB / SATA disks (block-mount) and SMB shares (ksmbd or Samba 4): the router as a small NAS. */
export default function Storage() {
  const t = useT();
  const toast = useToast();
  const nav = useRouter();
  const caps = useCapabilities();
  const disksOk = isAvailable(caps.data, 'storage.disks');
  const sambaOk = isAvailable(caps.data, 'storage.samba');
  const storage = useRouterQuery(STORAGE_KEY, getStorage, { enabled: disksOk, refetchInterval: 10_000 });
  const samba = useRouterQuery(SAMBA_KEY, getSamba, { enabled: sambaOk, refetchInterval: 15_000 });
  const host = useShareHost();
  const [actionsFor, setActionsFor] = useState<Partition | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [editingWorkgroup, setEditingWorkgroup] = useState(false);
  const run = useRouterMutation((conn, p: Pending) => p.run(conn), [STORAGE_KEY, SAMBA_KEY]);

  const shares = samba.data?.shares ?? [];
  const perform = (p: Pending) =>
    run.mutate(p, {
      onSuccess: () => toast(p.done),
      onError: (e) => toast(storageErrorText(t, e, p.partition), 'error'),
    });

  const askUnmount = (p: Partition) => {
    const affected = sharesOn(shares, p).map((s) => s.name);
    setPending({
      title: t('storage:unmountTitle', { name: p.label ?? p.name }),
      consequences: [
        t('storage:unmountConsequence', { path: p.mount ?? '' }),
        ...(affected.length ? [t('storage:unmountShares', { names: affected.join(t('listSeparator')) })] : []),
      ],
      confirmLabel: t('storage:actions.unmount'),
      run: (conn) => unmount(conn, p),
      done: t('storage:unmounted'),
      partition: p,
    });
  };
  const askRemove = (d: Disk) => {
    const affected = d.partitions.flatMap((p) => sharesOn(shares, p)).map((s) => s.name);
    setPending({
      title: t('storage:safeRemoveTitle', { name: d.name }),
      consequences: [
        t('storage:safeRemoveConsequence', { name: d.name }),
        ...(affected.length ? [t('storage:unmountShares', { names: affected.join(t('listSeparator')) })] : []),
      ],
      confirmLabel: t('storage:safeRemove', { name: d.name }),
      run: (conn) => safeRemove(conn, d),
      done: t('storage:removed', { name: d.name }),
    });
  };
  const mountNow = (p: Partition) => {
    // Mounted before: same place, same boot setting. New disks get their settings page first.
    if (!p.fstab?.target) {
      nav.push(mountHref(p));
      return;
    }
    perform({
      title: '',
      consequences: [],
      confirmLabel: '',
      run: (conn) => mountPartition(conn, p.dev, defaultTarget(p), p.fstab!.enabled),
      done: t('storage:mounted', { path: defaultTarget(p) }),
      partition: p,
    });
  };

  const switchSamba = (s: SambaState, on: boolean) => {
    const job: Pending = {
      title: t('storage:samba.confirmOff'),
      consequences: [t('storage:samba.confirmOffConsequence')],
      confirmLabel: t('common:confirm'),
      run: (conn) => setSambaEnabled(conn, s, on),
      done: on ? t('storage:samba.on') : t('storage:samba.off'),
    };
    if (on) perform(job);
    else setPending(job);
  };

  const refresh = () => Promise.all([caps.refetch(), disksOk && storage.refetch(), sambaOk && samba.refetch()]);
  const error = storage.error ?? samba.error;
  const disksMissing = missingPackages(caps.data, 'storage.disks');
  const sambaMissing = missingPackages(caps.data, 'storage.samba');
  const roots = storage.data ? shareableMounts(storage.data.disks) : [];

  return (
    <>
      <Screen
        title={t('storage:title')}
        onRefresh={refresh}
        top={storage.data || samba.data ? <ConnectionBanner error={error} onRetry={() => void refresh()} /> : null}>
        {disksMissing ? (
          <Missing
            title={t('storage:samba.disksMissing')}
            message={t('storage:samba.disksMissingHint', { packages: disksMissing.join(', ') })}
            query={disksMissing[0]}
          />
        ) : disksOk ? (
          storage.data ? (
            <>
              {storage.data.disks.length ? (
                storage.data.disks.map((d) => (
                  <ListSection
                    key={d.name}
                    title={t(d.system ? 'storage:systemDisk' : 'storage:disk', {
                      name: d.name,
                      size: formatBytes(d.size),
                    })}>
                    {d.partitions.map((p) => (
                      <ListRow
                        key={p.dev}
                        title={p.label ? `${p.label} (${p.name})` : p.name}
                        subtitle={partitionLines(t, p)}
                        left={<StatusDot status={p.mount ? 'online' : 'offline'} />}
                        chevron={!p.system && !p.swap}
                        disabled={p.system || p.swap || run.isPending}
                        onPress={() => setActionsFor(p)}
                        testID={`storage-${p.name}`}
                      />
                    ))}
                    {!d.system && d.partitions.some((p) => p.mount) ? (
                      <ListRow
                        title={t('storage:safeRemove', { name: d.name })}
                        icon="power"
                        destructive
                        disabled={run.isPending}
                        onPress={() => askRemove(d)}
                        testID={`storage-remove-${d.name}`}
                      />
                    ) : null}
                  </ListSection>
                ))
              ) : (
                <ListSection footer={t('storage:noDisksHint')}>
                  <ListRow title={t('storage:noDisks')} icon="storage" disabled />
                </ListSection>
              )}
              <AppText variant="footnote" tone="secondary" style={styles.note}>
                {t('storage:formatHint')}
              </AppText>
            </>
          ) : storage.isError ? (
            <ErrorState error={storage.error} onRetry={() => void storage.refetch()} />
          ) : (
            <Loading />
          )
        ) : !caps.data ? (
          <Loading />
        ) : null}

        {sambaMissing ? (
          <Missing
            title={t('storage:samba.missing')}
            message={t('storage:samba.missingHint', { packages: sambaMissing.join(', ') })}
            query={sambaMissing[0]}
          />
        ) : sambaOk ? (
          samba.data ? (
            <>
              <ListSection
                title={t('storage:samba.section')}
                footer={
                  samba.data.both
                    ? t('storage:samba.both', { name: t(`storage:samba.server.${samba.data.package}`) })
                    : undefined
                }>
                <ListRow
                  title={t(`storage:samba.server.${samba.data.package}`)}
                  subtitle={samba.data.running ? t('storage:samba.running') : t('storage:samba.stopped')}
                  left={<StatusDot status={samba.data.running ? 'online' : 'offline'} />}
                  switchValue={samba.data.enabled}
                  onSwitch={(on) => switchSamba(samba.data!, on)}
                  disabled={run.isPending}
                  testID="samba-enabled"
                />
                <ListRow
                  title={t('storage:samba.workgroup')}
                  value={samba.data.workgroup}
                  chevron
                  disabled={run.isPending}
                  onPress={() => setEditingWorkgroup(true)}
                  testID="samba-workgroup"
                />
              </ListSection>
              <ListSection title={t('storage:samba.shares')} footer={t('storage:samba.copyHint')}>
                {samba.data.shares.length ? (
                  samba.data.shares.map((s) => (
                    <ListRow
                      key={s.section}
                      title={s.name || s.section}
                      subtitle={[s.path, permissionLine(t, s), host ? shareAddresses(host, s.name).unc : null]
                        .filter(Boolean)
                        .join('\n')}
                      icon="share"
                      chevron
                      onPress={() => nav.push(shareHref(s.section))}
                      onLongPress={() => {
                        if (!host) return;
                        void Clipboard.setStringAsync(shareAddresses(host, s.name).unc);
                        toast(t('common:copied'));
                      }}
                      testID={`samba-share-${s.section}`}
                    />
                  ))
                ) : (
                  <ListRow title={t('storage:samba.noShares')} disabled />
                )}
              </ListSection>
              <GlassButton
                label={t('storage:samba.add')}
                icon="plus"
                variant="primary"
                disabled={run.isPending || (disksOk && !roots.length)}
                onPress={() => nav.push(shareHref())}
                testID="samba-add"
              />
              {disksOk && storage.data && !roots.length ? (
                <AppText variant="footnote" tone="secondary" align="center">
                  {t('storage:samba.addNeedsDisk')}
                </AppText>
              ) : null}
            </>
          ) : samba.isError ? (
            <ErrorState error={samba.error} onRetry={() => void samba.refetch()} />
          ) : (
            <Loading />
          )
        ) : null}
      </Screen>

      <ActionSheet
        visible={!!actionsFor}
        title={actionsFor ? (actionsFor.label ?? actionsFor.name) : undefined}
        message={actionsFor ? partitionLines(t, actionsFor) : undefined}
        actions={
          actionsFor
            ? [
                actionsFor.mount
                  ? {
                      label: t('storage:actions.unmount'),
                      icon: 'stop',
                      destructive: true,
                      onPress: () => {
                        const p = actionsFor;
                        setActionsFor(null);
                        askUnmount(p);
                      },
                    }
                  : {
                      label: t('storage:actions.mount'),
                      icon: 'download',
                      onPress: () => {
                        const p = actionsFor;
                        setActionsFor(null);
                        mountNow(p);
                      },
                    },
                {
                  label: t('storage:actions.settings'),
                  icon: 'settings',
                  onPress: () => {
                    const p = actionsFor;
                    setActionsFor(null);
                    nav.push(mountHref(p));
                  },
                },
              ]
            : []
        }
        onCancel={() => setActionsFor(null)}
      />
      <RiskConfirm
        visible={!!pending}
        level="medium"
        disruptive
        title={pending?.title ?? ''}
        consequences={pending?.consequences ?? []}
        confirmLabel={pending?.confirmLabel ?? ''}
        onConfirm={() => {
          const p = pending;
          setPending(null);
          if (p) perform(p);
        }}
        onCancel={() => setPending(null)}
      />
      <PromptSheet
        visible={editingWorkgroup}
        title={t('storage:samba.workgroup')}
        initialValue={samba.data?.workgroup}
        hint={t('storage:samba.workgroupHint')}
        confirmLabel={t('common:save')}
        inputProps={{ autoCapitalize: 'characters', autoCorrect: false }}
        validate={(v) => (validWorkgroup(v) ? undefined : t('storage:samba.workgroupInvalid'))}
        onSubmit={(v) => {
          setEditingWorkgroup(false);
          const s = samba.data;
          if (!s || v.trim().toUpperCase() === s.workgroup) return;
          perform({
            title: '',
            consequences: [],
            confirmLabel: '',
            run: (conn) => saveSamba(conn, s, workgroupChanges(s, v)),
            done: t('storage:saved'),
          });
        }}
        onCancel={() => setEditingWorkgroup(false)}
      />
    </>
  );
}

/** A missing package, with the way to the package list (searching for it). */
function Missing({ title, message, query }: { title: string; message: string; query: string }) {
  const t = useT();
  const nav = useRouter();
  return (
    <GlassCard contentStyle={styles.card}>
      <AppText variant="headline">{title}</AppText>
      <AppText variant="footnote" tone="secondary">
        {message}
      </AppText>
      <GlassButton
        label={t('storage:samba.install')}
        icon="package"
        compact
        onPress={() => nav.push(`/more/packages?q=${encodeURIComponent(query)}`)}
      />
    </GlassCard>
  );
}

function Loading() {
  return (
    <View style={styles.loading}>
      {[0, 1].map((i) => (
        <Skeleton key={i} height={64} radius={14} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.s },
  note: { paddingHorizontal: spacing.l },
  card: { gap: spacing.s },
});
