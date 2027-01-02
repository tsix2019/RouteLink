import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Finding, FindingLevel } from '@/features/security-audit/audit';
import {
  fixAvailability,
  mergeFixes,
  planAllFixes,
  type AuditFix,
  type FixContext,
  type FixTouches,
} from '@/features/security-audit/fixes';
import { ExposureSection } from '@/features/security-audit/ExposureSection';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { useAuditRepair, useSecurityAudit } from '@/hooks/security-audit';
import { useT } from '@/i18n';
import { useRouters } from '@/state/routers';
import { AppText } from '@/ui/AppText';
import { describeError } from '@/ui/errorText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { Icon, type IconName } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { Screen } from '@/ui/Screen';
import { Badge, type BadgeTone } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';

const TONE: Record<FindingLevel, BadgeTone> = { danger: 'danger', warn: 'warning', info: 'neutral' };
const ICON: Record<FindingLevel, IconName> = { danger: 'error', warn: 'warning', info: 'info' };
/** Consequences in this order; the clock sync has none worth a line. */
const TOUCH_ORDER = ['firewall', 'wireless', 'ssh', 'upnp'] as const satisfies readonly FixTouches[];

/**
 * Router security checkup: a score and what to fix. Each finding links to the screen that fixes it, and
 * the ones that are safe to change from here get a Fix button (and, together, Fix all).
 */
export default function SecurityCheckup() {
  const t = useT();
  const nav = useRouter();
  const toast = useToast();
  const { colors } = useTheme();
  const { router } = useActiveRouter();
  const updateRouter = useRouters((s) => s.update);
  const audit = useSecurityAudit();
  const repair = useAuditRepair();
  const data = audit.data;
  const [pending, setPending] = useState<AuditFix[] | null>(null);

  const ctx: FixContext = { appKeyInstalled: data?.appKeyInstalled ?? null };
  const allFixes = data ? planAllFixes(data.findings, data.snapshot, ctx) : [];
  const merged = pending ? mergeFixes(pending) : null;

  const scoreColor = !data
    ? colors.textSecondary
    : data.score >= 90
      ? colors.success
      : data.score >= 60
        ? colors.warning
        : colors.danger;

  const run = async (fixes: AuditFix[]) => {
    setPending(null);
    const before = data?.score;
    try {
      const outcome = await repair.mutateAsync(mergeFixes(fixes));
      if (outcome.status === 'rolled-back') {
        toast(t('more:security.rolledBack'), 'warning');
        return;
      }
      // The terminal would still offer the password, which the router no longer takes.
      if (router && fixes.some((f) => f.id === 'ssh-password')) await updateRouter(router.id, { sshAuth: 'key' });
      const after = (await audit.refetch()).data?.score;
      toast(t('more:security.fixed', { before: String(before ?? '–'), after: String(after ?? '–') }));
    } catch (e) {
      toast(describeError(t, e).title, 'error');
    }
  };

  const row = (f: Finding) => {
    const fixable = data ? fixAvailability(f, data.snapshot, ctx) : { kind: 'none' as const };
    const detail = t(`more:security.findingDetail.${f.id}`, { ...f.params });
    return (
      <ListRow
        key={f.id}
        title={t(`more:security.findingTitle.${f.id}`, { ...f.params })}
        subtitle={fixable.kind === 'needs-key' ? `${detail}\n${t('more:security.needsKey')}` : detail}
        left={
          <Icon
            name={ICON[f.level]}
            size={20}
            color={f.level === 'danger' ? colors.danger : f.level === 'warn' ? colors.warning : colors.textSecondary}
          />
        }
        badges={<Badge label={t(`more:security.level.${f.level}`)} tone={TONE[f.level]} />}
        right={
          fixable.kind === 'auto' ? (
            <GlassButton
              compact
              label={t('more:security.fix')}
              variant="primary"
              disabled={repair.isPending}
              onPress={() => setPending([fixable.fix])}
              testID={`security-fix-${f.id}`}
            />
          ) : fixable.kind === 'needs-key' && router ? (
            <GlassButton
              compact
              label={t('more:security.installKey')}
              onPress={() => nav.push(`/more/router/${router.id}`)}
              testID={`security-key-${f.id}`}
            />
          ) : undefined
        }
        chevron={!!f.fix}
        onPress={f.fix ? () => nav.push(f.fix!) : undefined}
        testID={`security-${f.id}`}
      />
    );
  };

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
          {allFixes.length > 1 ? (
            <GlassButton
              label={t('more:security.fixAll', { n: allFixes.length })}
              icon="shield"
              variant="primary"
              loading={repair.isPending}
              onPress={() => setPending(allFixes)}
              testID="security-fix-all"
            />
          ) : null}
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
          {data.snapshot.exposure ? <ExposureSection exposure={data.snapshot.exposure} /> : null}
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

      <RiskConfirm
        visible={!!merged}
        level="medium"
        disruptive={!!merged?.touches.some((x) => x !== 'clock')}
        title={
          pending && pending.length > 1
            ? t('more:security.confirmAllTitle', { n: pending.length })
            : t('more:security.confirmTitle')
        }
        consequences={
          merged
            ? [
                ...merged.settings.map((c) => t(`more:security.change.${c.key}`, (c.params ?? {}) as Record<string, unknown>)),
                ...TOUCH_ORDER.filter((x) => merged.touches.includes(x)).map((x) => t(`more:security.consequence.${x}`)),
                ...(merged.changes.length ? [t('more:security.consequence.rollback')] : []),
              ]
            : []
        }
        confirmLabel={t('more:security.confirmLabel')}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) void run(pending);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  score: { alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.l },
  loading: { gap: spacing.s },
});
