import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';

import { backupFileName } from '@/api/services/backup';
import { syncBackgroundCheck } from '@/features/background/task';
import { backupNow, historyOf, onHistoryChange } from '@/features/backup-history/auto';
import type { HistoryEntry } from '@/features/backup-history/retention';
import { deleteFromHistory, pruneHistory, readHistoryEntry, shareHistoryEntry } from '@/features/backup-history/store';
import { FeatureGate } from '@/features/capabilities/FeatureGate';
import { useRestoreFlow } from '@/features/maintenance/RestoreFlow';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useSystem } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { KEEP_CHOICES, useBackupHistorySettings } from '@/state/backup-history';
import { useSettings } from '@/state/settings';
import { ActionSheet } from '@/ui/ActionSheet';
import { AppText } from '@/ui/AppText';
import { Banner } from '@/ui/Feedback';
import { BusyOverlay } from '@/ui/BusyOverlay';
import { describeError } from '@/ui/errorText';
import { GlassButton } from '@/ui/GlassButton';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { Screen } from '@/ui/Screen';
import { SelectSheet } from '@/ui/SelectSheet';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatDayTime } from '@/utils/dates';
import { formatBytes } from '@/utils/format';

/** Automatic backups on the phone: settings, the list, and compare / restore / share / delete for each. */
export default function BackupHistory() {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const nav = useRouter();
  const { connection, router } = useActiveRouter();
  const hostname = useSystem().data?.hostname ?? 'OpenWrt';
  const settings = useBackupHistorySettings();
  const watching = useSettings((s) => s.notifyRouters.length > 0);
  const routerId = router?.id;
  // Files on the phone: read again whenever a backup is added or deleted.
  const [version, setVersion] = useState(0);
  const entries = useMemo(() => (routerId && version >= 0 ? historyOf(routerId) : []), [routerId, version]);
  const [busy, setBusy] = useState<string | null>(null);
  const [menu, setMenu] = useState<HistoryEntry | null>(null);
  const [picking, setPicking] = useState<HistoryEntry | null>(null);
  const [deleting, setDeleting] = useState<HistoryEntry | null>(null);
  const [choosingKeep, setChoosingKeep] = useState(false);
  const fail = (e: unknown) => toast(describeError(t, e).title, 'error');

  const reload = () => setVersion((v) => v + 1);
  useEffect(() => onHistoryChange(() => setVersion((v) => v + 1)), []);

  const when = (e: HistoryEntry) => formatDayTime(e.createdAt / 1000, lang, { year: true });

  const now = async () => {
    if (!connection) return;
    setBusy(t('more:backupScreen.downloading'));
    try {
      await backupNow(connection, 'manual');
      toast(t('more:backupHistory.saved'));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const restore = useRestoreFlow();

  const compare = (a: HistoryEntry, b: HistoryEntry | 'current') =>
    nav.push({ pathname: '/more/backup-diff', params: { a: a.id, b: b === 'current' ? 'current' : b.id } });

  const setWeekly = (weekly: boolean) => {
    settings.set({ weekly });
    void syncBackgroundCheck(watching).catch(() => undefined);
  };

  const setKeep = (keep: number) => {
    settings.set({ keep });
    setChoosingKeep(false);
    if (routerId) pruneHistory(routerId, keep);
    reload();
  };

  return (
    <>
      <Screen title={t('more:backupHistory.title')}>
        <FeatureGate feature="system.backup" icon="backup">
          <ListSection title={t('more:backupHistory.auto')} footer={t('more:backupHistory.autoFooter')}>
            <ListRow
              title={t('more:backupHistory.beforeChanges')}
              icon="shield"
              switchValue={settings.beforeChanges}
              onSwitch={(beforeChanges) => settings.set({ beforeChanges })}
              testID="history-before-changes"
            />
            <ListRow
              title={t('more:backupHistory.weekly')}
              icon="calendar"
              switchValue={settings.weekly}
              onSwitch={setWeekly}
              testID="history-weekly"
            />
            <ListRow
              title={t('more:backupHistory.keep')}
              icon="backup"
              value={t('more:backupHistory.keepValue', { count: settings.keep })}
              chevron
              onPress={() => setChoosingKeep(true)}
              testID="history-keep"
            />
          </ListSection>
          <GlassButton
            label={t('more:backupScreen.download')}
            icon="download"
            variant="primary"
            disabled={!!busy || !connection}
            onPress={() => void now()}
            testID="history-backup-now"
          />
          {picking ? (
            <Banner
              text={t('more:backupHistory.pickOther', { when: when(picking) })}
              action={{ label: t('cancel'), onPress: () => setPicking(null) }}
            />
          ) : null}
          <ListSection
            title={t('more:backupHistory.list', { count: entries.length })}
            footer={t('more:backupScreen.sensitive')}>
            {entries.length ? (
              entries.map((e) => (
                <ListRow
                  key={e.id}
                  icon={e.reason === 'weekly' ? 'calendar' : e.reason === 'manual' ? 'download' : 'shield'}
                  title={when(e)}
                  subtitle={`${t(`more:backupHistory.reasons.${e.reason}`)} · ${formatBytes(e.size)}`}
                  chevron
                  disabled={picking?.id === e.id}
                  onPress={() => {
                    if (!picking) return setMenu(e);
                    const older = picking.createdAt < e.createdAt ? picking : e;
                    setPicking(null);
                    compare(older, older === e ? picking : e);
                  }}
                  testID={`history-${e.id}`}
                />
              ))
            ) : (
              <ListRow title={t('more:backupHistory.empty')} disabled />
            )}
          </ListSection>
          <AppText variant="footnote" tone="tertiary" style={styles.note}>
            {t('more:backupHistory.local')}
          </AppText>
        </FeatureGate>
      </Screen>

      <ActionSheet
        visible={!!menu}
        title={menu ? when(menu) : undefined}
        message={menu ? t(`more:backupHistory.reasons.${menu.reason}`) : undefined}
        actions={
          menu
            ? [
                {
                  label: t('more:backupHistory.compareCurrent'),
                  icon: 'sync' as const,
                  disabled: !connection,
                  onPress: () => {
                    setMenu(null);
                    compare(menu, 'current');
                  },
                },
                {
                  label: t('more:backupHistory.compareOther'),
                  icon: 'filter' as const,
                  disabled: entries.length < 2,
                  onPress: () => {
                    setPicking(menu);
                    setMenu(null);
                  },
                },
                {
                  label: t('more:backupScreen.restore'),
                  icon: 'reset' as const,
                  onPress: () => {
                    const e = menu;
                    setMenu(null);
                    restore.start({ name: when(e), read: () => readHistoryEntry(e) });
                  },
                },
                {
                  label: t('more:backupScreen.share'),
                  icon: 'share' as const,
                  onPress: () => {
                    const e = menu;
                    setMenu(null);
                    shareHistoryEntry(e, backupFileName(hostname, new Date(e.createdAt)), t('more:backupScreen.share')).catch(
                      fail,
                    );
                  },
                },
                {
                  label: t('more:backupScreen.delete'),
                  icon: 'trash' as const,
                  destructive: true,
                  onPress: () => {
                    setDeleting(menu);
                    setMenu(null);
                  },
                },
              ]
            : []
        }
        onCancel={() => setMenu(null)}
      />
      <SelectSheet
        visible={choosingKeep}
        title={t('more:backupHistory.keep')}
        options={KEEP_CHOICES.map((n) => ({ value: String(n), label: t('more:backupHistory.keepValue', { count: n }) }))}
        value={String(settings.keep)}
        onSelect={(v) => setKeep(Number(v))}
        onCancel={() => setChoosingKeep(false)}
      />
      {restore.element}
      <RiskConfirm
        visible={!!deleting}
        level="medium"
        title={t('more:backupScreen.deleteTitle', { name: deleting ? when(deleting) : '' })}
        consequences={[t('more:backupScreen.deleteConsequence')]}
        confirmLabel={t('more:backupScreen.delete')}
        onConfirm={() => {
          if (deleting) deleteFromHistory(deleting);
          setDeleting(null);
          reload();
        }}
        onCancel={() => setDeleting(null)}
      />
      <BusyOverlay visible={!!busy} title={busy ?? ''} />
    </>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: spacing.l },
});
