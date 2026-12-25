import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet } from 'react-native';

import {
  defaultTarget,
  getStorage,
  mountPartition,
  saveMountConfig,
  validateTarget,
  type Disk,
  type Partition,
} from '@/api/services/storage';
import { SAMBA_KEY, STORAGE_KEY, storageErrorText } from '@/features/storage/helpers';
import { useRouterMutation, useRouterQuery } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { differs, FormPlaceholder, FormScreen, useFormExit, useLoaded } from '@/ui/FormScreen';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { TextField } from '@/ui/TextField';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatBytes } from '@/utils/format';

/** Where a partition (`?dev=`) mounts and whether it mounts at boot; mounts it when it isn't. */
export default function EditMount() {
  const t = useT();
  const params = useLocalSearchParams<{ dev?: string }>();
  const state = useRouterQuery(STORAGE_KEY, getStorage);
  const partition = useLoaded(
    state.data?.disks.flatMap((d) => d.partitions).find((p) => p.dev === params.dev && !p.system && !p.swap),
  );
  if (!state.data || !partition) {
    return (
      <FormPlaceholder
        title={t('storage:mount.title')}
        error={state.error}
        onRetry={() => void state.refetch()}
        missing={!!state.data && !partition}
      />
    );
  }
  return <MountForm partition={partition} disks={state.data.disks} />;
}

function MountForm({ partition: p, disks }: { partition: Partition; disks: Disk[] }) {
  const t = useT();
  const toast = useToast();
  const exit = useFormExit();
  const [initial] = useState(() => ({ target: defaultTarget(p), autoMount: p.fstab ? p.fstab.enabled : true }));
  const [input, setInput] = useState(initial);
  const [error, setError] = useState<string>();
  const mounted = !!p.mount;
  const save = useRouterMutation(
    (conn, v: typeof input) =>
      mounted
        ? saveMountConfig(conn, p.dev, v.target, v.autoMount)
        : mountPartition(conn, p.dev, v.target, v.autoMount),
    [STORAGE_KEY, SAMBA_KEY],
  );

  const submit = () => {
    const problem = validateTarget(input.target, p, disks);
    if (problem) {
      setError(t(`storage:mount.error.${problem}`));
      return;
    }
    save.mutate(input, {
      onSuccess: () => {
        toast(mounted ? t('storage:saved') : t('storage:mounted', { path: input.target.trim() }));
        exit.back();
      },
      onError: (e) => toast(storageErrorText(t, e, p), 'error'),
    });
  };

  const info: [string, string | undefined][] = [
    [t('storage:mount.device'), p.dev],
    [t('storage:mount.filesystem'), p.fstype],
    [t('storage:mount.size'), formatBytes(p.size)],
    [t('storage:mount.label'), p.label],
    [t('storage:mount.uuid'), p.uuid],
  ];
  return (
    <FormScreen
      title={t('storage:mount.title')}
      dirty={differs(input, initial)}
      leaving={exit.leaving}
      onSave={submit}
      saving={save.isPending}
      saveLabel={mounted ? undefined : t('storage:mount.saveAndMount')}
      testID="mount-form">
      <ListSection>
        {info
          .filter((row): row is [string, string] => !!row[1])
          .map(([title, value]) => (
            <ListRow key={title} title={title} value={value} />
          ))}
      </ListSection>
      <GlassCard contentStyle={styles.card}>
        <TextField
          label={t('storage:mount.target')}
          value={input.target}
          onChangeText={(target) => {
            setInput((v) => ({ ...v, target: target.trim() }));
            setError(undefined);
          }}
          hint={t('storage:mount.targetHint')}
          autoCapitalize="none"
          autoCorrect={false}
          monospace
          error={error}
          testID="mount-target"
        />
      </GlassCard>
      <ListSection footer={t('storage:mount.autoMountHint')}>
        <ListRow
          title={t('storage:mount.autoMount')}
          switchValue={input.autoMount}
          onSwitch={(autoMount) => setInput((v) => ({ ...v, autoMount }))}
          testID="mount-auto"
        />
      </ListSection>
      {mounted && input.target !== p.mount ? (
        <AppText variant="footnote" tone="secondary" style={styles.note}>
          {t('storage:mount.laterHint')}
        </AppText>
      ) : null}
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.m },
  note: { paddingHorizontal: spacing.l },
});
