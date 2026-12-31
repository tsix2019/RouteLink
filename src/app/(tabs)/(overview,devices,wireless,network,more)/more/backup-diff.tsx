import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { readBackup } from '@/api/backup-archive';
import { downloadBackup } from '@/api/services/backup';
import { changedFiles, collapseDiff, diffBackups, maskSecret, type FileDiff } from '@/api/services/backup-diff';
import { historyOf } from '@/features/backup-history/auto';
import { readHistoryEntry } from '@/features/backup-history/store';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useRouterQuery } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { MONO_FONT, spacing } from '@/ui/theme/tokens';
import { formatDayTime } from '@/utils/dates';

/** Lines shown per file before "show all": a whole-file change (a new config) can be long. */
const MAX_ROWS = 80;

/** Two backups of the history (or one and the router's configuration now), compared config file by config file. */
export default function BackupDiff() {
  const t = useT();
  const lang = useLang();
  const { router } = useActiveRouter();
  const { a, b } = useLocalSearchParams<{ a: string; b: string }>();
  const [secrets, setSecrets] = useState(false);
  const [showSame, setShowSame] = useState(false);

  const diff = useRouterQuery(
    ['backup-diff', a, b],
    async (conn) => {
      const entries = router ? historyOf(router.id) : [];
      const load = async (id: string) => {
        if (id === 'current') return readBackup(await downloadBackup(conn));
        const entry = entries.find((e) => e.id === id);
        if (!entry) throw new Error(t('more:backupHistory.missing'));
        return readBackup(await readHistoryEntry(entry));
      };
      const [before, after] = await Promise.all([load(a), load(b)]);
      const label = (id: string) => {
        const entry = entries.find((e) => e.id === id);
        return entry ? formatDayTime(entry.createdAt / 1000, lang, { year: true }) : t('more:backupHistory.current');
      };
      return { files: diffBackups(before, after), before: label(a), after: label(b) };
    },
    { staleTime: Infinity, gcTime: 0 },
  );

  const changed = diff.data ? changedFiles(diff.data.files) : [];
  const same = diff.data ? diff.data.files.filter((f) => f.status === 'same') : [];

  return (
    <Screen title={t('more:backupHistory.compareTitle')}>
      {diff.error ? (
        <ErrorState error={diff.error} onRetry={() => void diff.refetch()} />
      ) : !diff.data ? (
        <View style={styles.loading}>
          <Skeleton height={20} />
          <Skeleton height={120} />
        </View>
      ) : (
        <>
          <AppText variant="footnote" tone="secondary" style={styles.note}>
            {t('more:backupHistory.compareSummary', {
              before: diff.data.before,
              after: diff.data.after,
              count: changed.length,
            })}
          </AppText>
          <ListSection>
            <ListRow
              title={t('more:backupHistory.showSecrets')}
              icon="key"
              switchValue={secrets}
              onSwitch={setSecrets}
              testID="diff-secrets"
            />
          </ListSection>
          {changed.length ? (
            changed.map((f) => <FileCard key={f.path} file={f} secrets={secrets} />)
          ) : (
            <EmptyState icon="check" title={t('more:backupHistory.noChanges')} />
          )}
          {same.length ? (
            <ListSection
              title={t('more:backupHistory.unchanged', { count: same.length })}
              footer={showSame ? same.map((f) => f.name).join(', ') : undefined}>
              <ListRow
                title={showSame ? t('more:backupHistory.hideUnchanged') : t('more:backupHistory.listUnchanged')}
                onPress={() => setShowSame((v) => !v)}
                testID="diff-unchanged"
              />
            </ListSection>
          ) : null}
        </>
      )}
    </Screen>
  );
}

function FileCard({ file, secrets }: { file: FileDiff; secrets: boolean }) {
  const t = useT();
  const { colors } = useTheme();
  const [all, setAll] = useState(false);
  const rows = collapseDiff(file.lines);
  const shown = all ? rows : rows.slice(0, MAX_ROWS);
  const text = (s: string) => (secrets ? s : maskSecret(s));
  return (
    <GlassCard
      title={file.name}
      subtitle={`${t(`more:backupHistory.status.${file.status}`)} · +${file.added} −${file.removed}`}
      icon={file.isConfig ? 'settings' : 'logs'}
      testID={`diff-${file.name}`}>
      <View style={styles.lines}>
        {shown.map((row, i) =>
          row.kind === 'skip' ? (
            <AppText key={i} variant="footnote" tone="tertiary" style={styles.skip}>
              {t('more:backupHistory.skipped', { count: row.count })}
            </AppText>
          ) : (
            <AppText
              key={i}
              variant="mono"
              style={[
                styles.line,
                row.kind === 'add' && { color: colors.success, backgroundColor: `${colors.success}1F` },
                row.kind === 'del' && { color: colors.danger, backgroundColor: `${colors.danger}1F` },
              ]}>
              {`${row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '} ${text(row.text).replace(/\t/g, '  ')}`}
            </AppText>
          ),
        )}
      </View>
      {rows.length > MAX_ROWS && !all ? (
        <AppText variant="footnote" tone="accent" onPress={() => setAll(true)} style={styles.skip}>
          {t('more:backupHistory.showAll', { count: rows.length - MAX_ROWS })}
        </AppText>
      ) : null}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: spacing.l },
  loading: { padding: spacing.l, gap: spacing.m },
  lines: { gap: 1 },
  line: { fontFamily: MONO_FONT, fontSize: 12, paddingHorizontal: spacing.xs, borderRadius: 4 },
  skip: { paddingVertical: spacing.xs, paddingHorizontal: spacing.xs },
});
