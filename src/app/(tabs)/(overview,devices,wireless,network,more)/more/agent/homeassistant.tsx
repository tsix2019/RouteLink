import { useState } from 'react';
import { StyleSheet } from 'react-native';

import {
  getHass,
  HASS_DEVICE_CHOICES,
  hassChanges,
  hassStatus,
  validateHass,
  type HassDevices,
  type HassIssue,
  type HassSettings,
  type HassStatus,
} from '@/api/services/agent-hass';
import { uci } from '@/api/uci';
import { AgentGate } from '@/features/agent/AgentGate';
import { useApplyRules, usePluginModule } from '@/features/control/hooks';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { AGENT_KEY } from '@/hooks/agent-queries';
import { useRouterQuery } from '@/hooks/router-queries';
import { useLang, useT, type AppLanguage, type AppT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { describeError } from '@/ui/errorText';
import { Banner, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { SelectSheet } from '@/ui/SelectSheet';
import { TextField } from '@/ui/TextField';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatDayTime } from '@/utils/dates';

/** Home Assistant over MQTT (spec 2026-12-25): the broker, which devices it gets, the connection's state. */
export default function HomeAssistantScreen() {
  const t = useT();
  return (
    <Screen title={t('control:hass.title')}>
      <AgentGate>{() => <HassContent />}</AgentGate>
    </Screen>
  );
}

function statusText(
  t: AppT,
  lang: AppLanguage,
  s: HassStatus | undefined,
): { text: string; sub?: string; bad: boolean } {
  if (!s?.enabled) return { text: t('control:hass.status.off'), bad: false };
  if (s.connected)
    return {
      text: t('control:hass.status.connected', { devices: s.devices, entities: s.entities }),
      sub: s.since ? t('control:hass.status.since', { time: formatDayTime(s.since, lang) }) : undefined,
      bad: false,
    };
  if (s.lastError) return { text: t('control:hass.status.failed', { error: s.lastError }), bad: true };
  return { text: t('control:hass.status.connecting'), bad: false };
}

function HassContent() {
  const { supported } = usePluginModule('mqtt');
  const settings = useRouterQuery([AGENT_KEY, 'hass'], getHass, { enabled: supported });
  const t = useT();
  if (!supported) return <Banner tone="warning" text={t('control:needsUpgrade')} />;
  if (!settings.data) return <Skeleton height={320} radius={16} />;
  return <HassForm saved={settings.data} />;
}

function HassForm({ saved }: { saved: HassSettings }) {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const { connection } = useActiveRouter();
  const apply = useApplyRules();
  const status = useRouterQuery([AGENT_KEY, 'hass-status'], hassStatus, { refetchInterval: 5_000 });
  const [s, setS] = useState(saved);
  const [port, setPort] = useState(String(saved.port));
  const [picking, setPicking] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const set = (patch: Partial<HassSettings>) => setS((v) => ({ ...v, ...patch }));
  const draft = { ...s, port: /^\d+$/.test(port) ? Number(port) : NaN };
  const issues = validateHass(draft);
  const issue = (k: HassIssue) =>
    showIssues && issues.includes(k) ? t(`control:hass.issues.${k}` as 'control:hass.issues.host') : undefined;
  const st = statusText(t, lang, status.data);

  const save = async () => {
    if (issues.length) {
      setShowIssues(true);
      return;
    }
    if (!connection) return;
    const current = await uci.get(connection, 'routelink');
    apply.mutate(hassChanges(current, draft), {
      onSuccess: () => toast(t('control:hass.saved')),
      onError: (e) => toast(describeError(t, e).title, 'error'),
    });
  };

  return (
    <>
      <ListSection title={t('control:hass.status.title')} footer={t('control:hass.intro')}>
        <ListRow icon={st.bad ? 'warning' : 'sync'} title={st.text} subtitle={st.sub} testID="hass-status" />
      </ListSection>
      <ListSection>
        <ListRow
          title={t('control:hass.enabled')}
          icon="power"
          switchValue={s.enabled}
          onSwitch={(enabled) => set({ enabled })}
          testID="hass-enabled"
        />
      </ListSection>
      <GlassCard title={t('control:hass.broker')} icon="server" contentStyle={styles.card}>
        <TextField
          label={t('control:hass.host')}
          value={s.host}
          onChangeText={(host) => set({ host })}
          placeholder="192.168.1.10"
          hint={t('control:hass.hostHint')}
          keyboardType="url"
          error={issue('host')}
          testID="hass-host"
        />
        <TextField
          label={t('control:hass.port')}
          value={port}
          onChangeText={setPort}
          placeholder="1883"
          keyboardType="number-pad"
          error={issue('port')}
        />
        <TextField
          label={t('control:hass.username')}
          value={s.username}
          onChangeText={(username) => set({ username })}
          testID="hass-username"
        />
        <TextField
          label={t('control:hass.password')}
          value={s.password}
          onChangeText={(password) => set({ password })}
          secret
          hint={t('control:hass.credentialsHint')}
          testID="hass-password"
        />
        <AppText variant="footnote" tone="tertiary">
          {t('control:hass.plain')}
        </AppText>
      </GlassCard>
      <ListSection footer={t('control:hass.devicesHint')}>
        <ListRow
          title={t('control:hass.devices')}
          icon="devices"
          value={t(`control:hass.deviceChoices.${s.devices}`)}
          chevron
          onPress={() => setPicking(true)}
          testID="hass-devices"
        />
      </ListSection>
      <GlassCard title={t('control:hass.advanced')} icon="settings" contentStyle={styles.card}>
        <TextField
          label={t('control:hass.baseTopic')}
          value={s.baseTopic}
          onChangeText={(baseTopic) => set({ baseTopic })}
          error={issue('base-topic')}
        />
        <TextField
          label={t('control:hass.prefix')}
          value={s.discoveryPrefix}
          onChangeText={(discoveryPrefix) => set({ discoveryPrefix })}
          error={issue('prefix')}
        />
        <TextField
          label={t('control:hass.nodeId')}
          value={s.nodeId}
          onChangeText={(nodeId) => set({ nodeId })}
          placeholder={status.data?.nodeId || undefined}
          hint={t('control:hass.nodeIdHint')}
          error={issue('node-id')}
        />
      </GlassCard>
      <GlassButton
        label={t('control:hass.save')}
        variant="primary"
        loading={apply.isPending}
        disabled={apply.isPending}
        onPress={() => void save()}
        testID="hass-save"
      />
      <AppText variant="footnote" tone="secondary" style={styles.where}>
        {t('control:hass.where')}
      </AppText>
      <SelectSheet
        visible={picking}
        title={t('control:hass.devices')}
        options={HASS_DEVICE_CHOICES.map((d) => ({ value: d as string, label: t(`control:hass.deviceChoices.${d}`) }))}
        value={s.devices}
        onSelect={(v) => {
          set({ devices: v as HassDevices });
          setPicking(false);
        }}
        onCancel={() => setPicking(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.s },
  where: { paddingHorizontal: spacing.m },
});
