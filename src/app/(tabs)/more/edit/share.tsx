import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { isAvailable } from '@/api/capabilities';
import {
  deleteShareChanges,
  getSamba,
  openToAll,
  permissionsChanged,
  saveSamba,
  shareAddresses,
  shareChanges,
  splitUsers,
  validateShare,
  type SambaShare,
  type SambaState,
  type ShareInput,
} from '@/api/services/samba';
import { getStorage, shareableMounts, type Partition } from '@/api/services/storage';
import type { UbusCall } from '@/api/ubus/types';
import { SAMBA_KEY, STORAGE_KEY, storageErrorText, useShareHost } from '@/features/storage/helpers';
import { useCapabilities, useRouterMutation, useRouterQuery } from '@/hooks/router-queries';
import { useT, type AppT } from '@/i18n';
import { differs, FormPlaceholder, FormScreen, useFormExit, useLoaded } from '@/ui/FormScreen';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { SelectSheet } from '@/ui/SelectSheet';
import { TextField } from '@/ui/TextField';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatBytes } from '@/utils/format';

/** What a share's settings mean, for the confirmation. */
function permissionConsequences(t: AppT, input: ShareInput): string[] {
  const users = splitUsers(input.users);
  if (openToAll(input)) return [t('storage:share.permOpen')];
  return [
    input.guest ? t('storage:share.permGuest') : null,
    users.length ? t('storage:share.permUsers', { users: users.join(', ') }) : t('storage:share.permAll'),
    input.readOnly ? t('storage:share.permReadOnly') : t('storage:share.permWrite'),
  ].filter((x): x is string => !!x);
}

/** Add an SMB share, or edit `?section=`. Permission changes are confirmed first. */
export default function EditShare() {
  const t = useT();
  const params = useLocalSearchParams<{ section?: string }>();
  const caps = useCapabilities();
  const disksOk = isAvailable(caps.data, 'storage.disks');
  const samba = useRouterQuery(SAMBA_KEY, getSamba);
  const storage = useRouterQuery(STORAGE_KEY, getStorage, { enabled: disksOk });
  const share = useLoaded(params.section ? samba.data?.shares.find((s) => s.section === params.section) : undefined);
  const title = params.section ? t('storage:share.edit') : t('storage:share.add');
  const loading = !caps.data || !samba.data || (disksOk && !storage.data);
  if (loading || (params.section && !share)) {
    return (
      <FormPlaceholder
        title={title}
        error={samba.error ?? storage.error}
        onRetry={() => void Promise.all([samba.refetch(), storage.refetch()])}
        missing={!loading && !!params.section && !share}
      />
    );
  }
  // Without block-mount the disks are unknown: any absolute path will do.
  return (
    <ShareForm
      title={title}
      state={samba.data!}
      share={share}
      mounts={storage.data ? shareableMounts(storage.data.disks) : null}
    />
  );
}

function ShareForm({
  title,
  state,
  share,
  mounts,
}: {
  title: string;
  state: SambaState;
  share?: SambaShare;
  mounts: Partition[] | null;
}) {
  const t = useT();
  const toast = useToast();
  const exit = useFormExit();
  const host = useShareHost();
  const [initial] = useState<ShareInput>(() => ({
    name: share?.name ?? '',
    path: share?.path ?? mounts?.[0]?.mount ?? '',
    readOnly: share?.readOnly ?? false,
    guest: share?.guest ?? false,
    users: share?.users.join(', ') ?? '',
  }));
  const [input, setInput] = useState(initial);
  const [errors, setErrors] = useState<ReturnType<typeof validateShare>>({});
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState<'permissions' | 'delete' | null>(null);
  const save = useRouterMutation((conn, changes: UbusCall[]) => saveSamba(conn, state, changes), [SAMBA_KEY]);

  const set = (patch: Partial<ShareInput>) => {
    setInput((v) => ({ ...v, ...patch }));
    setErrors({});
  };
  const err = (key: keyof ShareInput) => (errors[key] ? t(`storage:share.error.${errors[key]!}`) : undefined);
  const done = (message: string) => ({
    onSuccess: () => {
      toast(message);
      exit.back();
    },
    onError: (e: unknown) => toast(storageErrorText(t, e), 'error'),
  });
  const commit = () => save.mutate(shareChanges(state, input, share), done(t('storage:share.saved')));
  const submit = () => {
    const found = validateShare(input, mounts ? mounts.map((m) => m.mount!) : [''], state.shares, share);
    setErrors(found);
    if (Object.keys(found).length) return;
    // Opening up a share, or changing who may use it, is confirmed first.
    if (share ? permissionsChanged(share, input) : openToAll(input)) setConfirm('permissions');
    else commit();
  };
  const addresses = share && host ? shareAddresses(host, share.name) : null;
  const copy = (value: string) => {
    void Clipboard.setStringAsync(value);
    toast(t('common:copied'));
  };

  return (
    <>
      <FormScreen
        title={title}
        dirty={differs(input, initial)}
        leaving={exit.leaving}
        onSave={submit}
        saving={save.isPending}
        onDelete={share ? () => setConfirm('delete') : undefined}
        deleteLabel={t('storage:share.delete')}
        testID="share-form">
        <GlassCard contentStyle={styles.card}>
          <TextField
            label={t('storage:share.name')}
            value={input.name}
            onChangeText={(name) => set({ name })}
            hint={t('storage:share.nameHint')}
            autoCapitalize="none"
            autoCorrect={false}
            error={err('name')}
            testID="share-name"
          />
          <TextField
            label={t('storage:share.path')}
            value={input.path}
            onChangeText={(path) => set({ path })}
            hint={t('storage:share.pathHint')}
            autoCapitalize="none"
            autoCorrect={false}
            monospace
            error={err('path')}
            testID="share-path"
          />
        </GlassCard>
        {mounts?.length ? (
          <ListSection>
            <ListRow
              title={t('storage:share.pick')}
              value={mounts.find((m) => input.path === m.mount || input.path.startsWith(`${m.mount}/`))?.mount}
              chevron
              onPress={() => setPicking(true)}
              testID="share-pick"
            />
          </ListSection>
        ) : null}
        <ListSection footer={t('storage:share.guestHint')}>
          <ListRow
            title={t('storage:share.readOnly')}
            switchValue={input.readOnly}
            onSwitch={(readOnly) => set({ readOnly })}
            testID="share-readonly"
          />
          <ListRow
            title={t('storage:share.guest')}
            switchValue={input.guest}
            onSwitch={(guest) => set({ guest })}
            testID="share-guest"
          />
        </ListSection>
        <GlassCard contentStyle={styles.card}>
          <TextField
            label={t('storage:share.users')}
            value={input.users}
            onChangeText={(users) => set({ users })}
            hint={t('storage:share.usersHint')}
            placeholder="alex, sam"
            autoCapitalize="none"
            autoCorrect={false}
            error={err('users')}
            testID="share-users"
          />
        </GlassCard>
        {addresses ? (
          <ListSection title={t('storage:share.address')} footer={t('storage:samba.copyHint')}>
            {[addresses.unc, addresses.url].map((a) => (
              <ListRow key={a} title={a} icon="copy" onPress={() => copy(a)} testID="share-address" />
            ))}
          </ListSection>
        ) : null}
      </FormScreen>

      <SelectSheet
        visible={picking}
        title={t('storage:share.pick')}
        options={(mounts ?? []).map((m) => ({
          value: m.mount!,
          label: `${m.mount} · ${m.label ?? m.name}${m.avail !== undefined ? ` · ${formatBytes(m.avail)}` : ''}`,
        }))}
        value={mounts?.find((m) => input.path === m.mount || input.path.startsWith(`${m.mount}/`))?.mount ?? ''}
        onSelect={(path) => {
          set({ path });
          setPicking(false);
        }}
        onCancel={() => setPicking(false)}
      />
      <RiskConfirm
        visible={confirm === 'permissions'}
        level="medium"
        disruptive={openToAll(input)}
        title={t('storage:share.permTitle', { name: input.name.trim() })}
        consequences={permissionConsequences(t, input)}
        confirmLabel={t('common:confirm')}
        onConfirm={() => {
          setConfirm(null);
          commit();
        }}
        onCancel={() => setConfirm(null)}
      />
      <RiskConfirm
        visible={confirm === 'delete'}
        level="medium"
        title={share ? t('storage:share.deleteTitle', { name: share.name }) : ''}
        consequences={[t('storage:share.deleteConsequence')]}
        confirmLabel={t('storage:share.delete')}
        onConfirm={() => {
          setConfirm(null);
          if (share) save.mutate(deleteShareChanges(state, share), done(t('storage:saved')));
        }}
        onCancel={() => setConfirm(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.m },
});
