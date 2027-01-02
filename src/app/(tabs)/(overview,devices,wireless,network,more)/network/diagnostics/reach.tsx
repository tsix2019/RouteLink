import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, Share, StyleSheet, View } from 'react-native';

import { normalizeReachHost } from '@/api/services/reach';
import type { ReachStep } from '@/features/diagnostics/reach';
import {
  reachEvidenceText,
  reachHeadline,
  reachMark,
  reachSummaryText,
  reachText,
} from '@/features/diagnostics/reach-present';
import { StatusMark, statusColor } from '@/features/diagnostics/StatusMark';
import { useReach, type ReachTarget } from '@/features/diagnostics/useReach';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useClients } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { describeError } from '@/ui/errorText';
import { Banner, EmptyState } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { HeaderButton, Screen } from '@/ui/Screen';
import { SelectSheet } from '@/ui/SelectSheet';
import { TextField } from '@/ui/TextField';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { formatClock } from '@/utils/dates';

/** Site access check (design D): why one device cannot open one site, step by step. Read-only. */
export default function ReachCheck() {
  const t = useT();
  const lang = useLang();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ mac?: string; host?: string }>();
  const { router, connection } = useActiveRouter();
  const clients = useClients();
  const [mac, setMac] = useState(params.mac ?? '');
  const [input, setInput] = useState(params.host ?? '');
  const [checked, setChecked] = useState(false);
  const [picking, setPicking] = useState(false);
  // Opened from a device with a site: check at once.
  const [target, setTarget] = useState<ReachTarget | null>(() => {
    const host = params.host ? normalizeReachHost(params.host) : null;
    return params.mac && host ? { mac: params.mac, host } : null;
  });
  const reach = useReach(target);
  const list = clients.data ?? [];
  const client = list.find((c) => c.mac === mac);
  const host = normalizeReachHost(input);
  const head = reachHeadline(t, reach.diagnosis, reach.running, !!reach.error);
  // The result belongs to the checked target, which the form may no longer show.
  const checkedName = target
    ? (reach.facts?.deviceName ?? list.find((c) => c.mac === target.mac)?.name ?? target.mac)
    : '';
  const busy = !!target && reach.running;
  const nameOf = (m: string) => reach.facts?.names[m] ?? m;

  const run = () => {
    setChecked(true);
    if (!mac || !host) return;
    if (target && target.mac === mac && target.host === host) reach.rerun();
    else setTarget({ mac, host });
  };
  const share = () => {
    if (!reach.facts || !reach.diagnosis) return;
    const name = router?.isDemo ? t('demoRouter') : (router?.name ?? '');
    const at = Math.floor((reach.finishedAt ?? Date.now()) / 1000);
    void Share.share({
      message: reachText(t, lang, { router: name, at, facts: reach.facts, diagnosis: reach.diagnosis }),
    });
  };

  return (
    <Screen
      title={t('diagnostics:reach.title')}
      headerRight={
        reach.diagnosis && !busy ? (
          <HeaderButton
            icon="share"
            onPress={share}
            accessibilityLabel={t('diagnostics:reach.share')}
            testID="reach-share"
          />
        ) : undefined
      }>
      {!connection ? (
        <EmptyState icon="router" title={t('errors:connection.offline')} />
      ) : (
        <>
          <ListSection>
            <ListRow
              title={t('diagnostics:reach.form.device')}
              icon="devices"
              value={client?.name ?? (mac || t('diagnostics:reach.form.chooseDevice'))}
              chevron
              onPress={() => setPicking(true)}
              testID="reach-device"
            />
          </ListSection>
          {checked && !mac ? (
            <AppText variant="footnote" tone="danger" style={styles.footer}>
              {t('diagnostics:reach.form.needDevice')}
            </AppText>
          ) : null}
          <GlassCard contentStyle={styles.form}>
            <TextField
              label={t('diagnostics:reach.form.host')}
              value={input}
              onChangeText={setInput}
              placeholder={t('diagnostics:reach.prompt.placeholder')}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={run}
              error={checked && !host ? t('diagnostics:reach.prompt.invalid') : undefined}
              testID="reach-host"
            />
            <GlassButton
              label={busy ? t('diagnostics:reach.form.running') : t('diagnostics:reach.form.run')}
              icon="search"
              loading={busy}
              disabled={busy}
              onPress={run}
              testID="reach-run"
            />
          </GlassCard>

          {target ? (
            <>
              <GlassCard contentStyle={styles.head} testID="reach-headline">
                <View style={styles.headRow}>
                  <StatusMark state={head.state} size={36} />
                  <View style={styles.flex}>
                    <AppText
                      variant="title"
                      style={
                        head.state !== 'running' && head.state !== 'pending'
                          ? { color: statusColor(colors, head.state) }
                          : undefined
                      }>
                      {head.title}
                    </AppText>
                    {head.detail ? (
                      <AppText variant="subhead" tone="secondary">
                        {head.detail}
                      </AppText>
                    ) : null}
                    <AppText variant="footnote" tone="secondary" testID="reach-checked">
                      {t('diagnostics:reach.checked', { device: checkedName, host: target.host })}
                    </AppText>
                    <AppText variant="footnote" tone="secondary">
                      {busy
                        ? t('diagnostics:reach.progress')
                        : reach.finishedAt
                          ? t('diagnostics:reach.finished', { time: formatClock(Math.floor(reach.finishedAt / 1000)) })
                          : ''}
                    </AppText>
                  </View>
                </View>
              </GlassCard>
              {reach.error ? (
                <Banner
                  tone="error"
                  text={t('diagnostics:reach.failed', { reason: describeError(t, reach.error).title })}
                />
              ) : null}
              {reach.diagnosis && !busy ? (
                <ListSection footer={t('diagnostics:reach.footer')}>
                  {reach.diagnosis.steps.map((step) => (
                    <StepRow key={step.id} step={step} nameOf={nameOf} />
                  ))}
                </ListSection>
              ) : null}
            </>
          ) : (
            <AppText variant="footnote" tone="tertiary" style={styles.footer}>
              {t('diagnostics:reach.footer')}
            </AppText>
          )}

          <SelectSheet
            visible={picking}
            title={t('diagnostics:reach.form.chooseDevice')}
            value={mac}
            options={list.map((c) => ({ value: c.mac, label: c.name, detail: c.online ? c.ipv4 : t('offline') }))}
            onSelect={(m) => {
              setMac(m);
              setPicking(false);
            }}
            onCancel={() => setPicking(false)}
          />
        </>
      )}
    </Screen>
  );
}

/** One step: status, summary and, on tap, the evidence behind it. */
function StepRow({ step, nameOf }: { step: ReachStep; nameOf: (mac: string) => string }) {
  const t = useT();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const mark = reachMark(step.status);
  const title = t(`diagnostics:reach.step.${step.id}`);
  const summary = reachSummaryText(t, step);
  const status = t(`diagnostics:reach.status.${step.status}`);
  // The evidence sits outside the button, so screen readers reach every line of it.
  return (
    <View style={styles.step}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('diagnostics:reach.stepLabel', { step: title, status, summary })}
        accessibilityHint={t(open ? 'diagnostics:reach.hideEvidence' : 'diagnostics:reach.showEvidence')}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.stepHead}
        testID={`reach-step-${step.id}`}>
        <StatusMark state={mark} />
        <View style={styles.flex}>
          <AppText variant="body">{title}</AppText>
          <AppText variant="footnote" tone="secondary">
            {summary}
          </AppText>
        </View>
        {step.status !== 'ok' ? (
          <AppText variant="footnote" weight="600" style={{ color: statusColor(colors, mark) }}>
            {status}
          </AppText>
        ) : null}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} color={colors.textTertiary} />
      </Pressable>
      {open
        ? step.evidence.map((e, i) => (
            <AppText key={`${e.kind}-${i}`} variant="footnote" tone="secondary" style={styles.evidence} selectable>
              {reachEvidenceText(t, e, nameOf)}
            </AppText>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.m },
  head: { gap: spacing.m },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.m },
  flex: { flex: 1, gap: 2 },
  footer: { marginHorizontal: spacing.l },
  step: { paddingHorizontal: spacing.l, paddingVertical: spacing.m, gap: spacing.s },
  stepHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.m },
  evidence: { marginLeft: 26 + spacing.m },
});
