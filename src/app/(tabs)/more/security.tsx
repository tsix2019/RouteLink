import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { Finding, FindingLevel } from '@/features/security-audit/audit';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { useSecurityAudit } from '@/hooks/security-audit';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { Icon, type IconName } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { Badge, type BadgeTone } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

const TONE: Record<FindingLevel, BadgeTone> = { danger: 'danger', warn: 'warning', info: 'neutral' };
const ICON: Record<FindingLevel, IconName> = { danger: 'error', warn: 'warning', info: 'info' };

/** Router security checkup: a score and what to fix, each finding linking to the screen that fixes it. */
export default function SecurityCheckup() {
  const t = useT();
  const nav = useRouter();
  const { colors } = useTheme();
  const audit = useSecurityAudit();
  const data = audit.data;

  const scoreColor = !data
    ? colors.textSecondary
    : data.score >= 90
      ? colors.success
      : data.score >= 60
        ? colors.warning
        : colors.danger;

  const row = (f: Finding) => (
    <ListRow
      key={f.id}
      title={t(`more:security.findingTitle.${f.id}`, { ...f.params })}
      subtitle={t(`more:security.findingDetail.${f.id}`, { ...f.params })}
      left={
        <Icon
          name={ICON[f.level]}
          size={20}
          color={f.level === 'danger' ? colors.danger : f.level === 'warn' ? colors.warning : colors.textSecondary}
        />
      }
      badges={<Badge label={t(`more:security.level.${f.level}`)} tone={TONE[f.level]} />}
      chevron={!!f.fix}
      onPress={f.fix ? () => nav.push(f.fix!) : undefined}
      testID={`security-${f.id}`}
    />
  );

  return (
    <Screen
      title={t('more:security.title')}
      onRefresh={() => audit.refetch()}
      top={data ? <ConnectionBanner error={audit.error} onRetry={() => void audit.refetch()} /> : null}>
      {data ? (
        <>
          <GlassCard contentStyle={styles.score} testID="security-score">
            <AppText variant="largeTitle" style={{ color: scoreColor }}>
              {data.score}
            </AppText>
            <AppText variant="subhead" tone="secondary" align="center">
              {data.findings.some((f) => f.level !== 'info')
                ? t('more:security.summaryIssues', { n: data.findings.filter((f) => f.level !== 'info').length })
                : t('more:security.summaryOk')}
            </AppText>
          </GlassCard>
          {data.findings.length ? (
            <ListSection footer={t('more:security.footer')}>{data.findings.map(row)}</ListSection>
          ) : (
            <ListSection footer={t('more:security.footer')}>
              <ListRow
                title={t('more:security.allClear')}
                left={<Icon name="shield" size={20} color={colors.success} />}
              />
            </ListSection>
          )}
        </>
      ) : audit.isError ? (
        <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
      ) : (
        <View style={styles.loading}>
          <Skeleton height={120} radius={20} />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={56} radius={14} />
          ))}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  score: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.l },
  loading: { gap: spacing.s },
});
