import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { isMobilityDomain } from '@/api/services/roaming';
import { isPhoneOnNetwork } from '@/api/services/wireless';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import {
  alignPlan,
  currentTarget,
  recommendedTarget,
  ssidGroups,
  type RoamIssue,
  type RoamTarget,
  type SsidGroup,
} from '@/features/roaming/consistency';
import { ROAMING_KEY, useGroupRoaming } from '@/features/roaming/useRoamingStatus';
import { usePhoneIp } from '@/features/wifi-tools/useGroupWifi';
import { bandLabel, encryptionLabel } from '@/features/wireless/labels';
import { useGroupApply } from '@/features/wireless/useGroupApply';
import { useClients } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { Banner, EmptyState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { Screen } from '@/ui/Screen';
import { TextField } from '@/ui/TextField';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';

/** Fast-roaming settings of one SSID, aligned on every AP that broadcasts it. */
export default function RoamingSsid() {
  const t = useT();
  const { ssid: raw } = useLocalSearchParams<{ ssid: string }>();
  const ssid = decodeURIComponent(raw ?? '');
  const { routers } = useGroupRoaming();
  const group = ssidGroups(routers).find((g) => g.ssid === ssid);
  const loading = routers.some((r) => r.isLoading);

  if (group) return <RoamingForm key={ssid} group={group} />;
  return (
    <Screen title={ssid} inTabs>
      {loading ? (
        <View style={styles.loading}>
          <Skeleton height={120} radius={22} />
          <Skeleton height={200} radius={22} />
        </View>
      ) : (
        <EmptyState icon="wifiOff" title={t('roaming:ssids.none')} />
      )}
    </Screen>
  );
}

/** Issues the network form fixes (its same-name sync), not the roaming options. */
const NETWORK_ISSUES: RoamIssue[] = ['key-mismatch', 'encryption-mismatch'];

function RoamingForm({ group }: { group: SsidGroup }) {
  const t = useT();
  const nav = useRouter();
  const toast = useToast();
  const client = useQueryClient();
  const { colors } = useTheme();
  const { router: active, group: ng } = useActiveRouter();
  const clients = useClients();
  const phoneIp = usePhoneIp();
  const groupApply = useGroupApply();
  const [target, setTarget] = useState<RoamTarget>(() => currentTarget(group));
  const [md, setMd] = useState(target.mobilityDomain ?? '');
  const [showIssues, setShowIssues] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const ftUnsupported = [...new Set(group.members.filter((m) => m.support.ft === false).map((m) => m.routerName))];
  const mdValid = !md || isMobilityDomain(md);
  const effective: RoamTarget = { ...target, mobilityDomain: md ? md.toLowerCase() : undefined };
  const phoneOn = (routerId: string, ifname?: string) =>
    isPhoneOnNetwork(phoneIp, clients.data ?? [], ifname, ng.gateway ? routerId : undefined);
  const plan = mdValid ? alignPlan(group, effective, phoneOn) : [];
  const routerName = (id: string) => group.members.find((m) => m.routerId === id)?.routerName ?? id;
  const sep = t('wifitools:separator');
  const set = (patch: Partial<RoamTarget>) => setTarget((x) => ({ ...x, ...patch }));
  const onOff = (b: boolean) => t(`roaming:ssids.${b ? 'on' : 'off'}`);

  const save = () => {
    if (!mdValid) {
      setShowIssues(true);
      return;
    }
    if (!plan.length) {
      toast(t('roaming:edit.noChanges'), 'info');
      return;
    }
    setConfirming(true);
  };

  const apply = async () => {
    setConfirming(false);
    const results = await groupApply.run(plan);
    await Promise.all(
      plan.map((s) => client.invalidateQueries({ queryKey: [s.routerId, ROAMING_KEY] })),
    );
    const skipped = results.filter((r) => r.status === 'skipped');
    const failed = results.filter((r) => r.status === 'failed' || (r.status === 'done' && r.outcome.status === 'rolled-back'));
    if (failed.length) {
      toast(
        t('wireless:sync.partial', { count: failed.length, names: failed.map((r) => routerName(r.routerId)).join(sep) }),
        'warning',
      );
    } else if (skipped.length) {
      toast(t('roaming:edit.skipped', { names: skipped.map((r) => routerName(r.routerId)).join(sep) }), 'warning');
    } else {
      toast(t('roaming:edit.done'));
      nav.back();
    }
  };

  const networkIssue = group.issues.find((i) => NETWORK_ISSUES.includes(i));
  const first = group.members[0];
  const networkLink = `/wireless/network/${encodeURIComponent(first.network.section)}${
    first.routerId === active?.id ? '' : `?router=${encodeURIComponent(first.routerId)}`
  }`;

  return (
    <>
      <Screen title={group.ssid} inTabs>
        {ftUnsupported.length ? (
          <Banner tone="warning" text={t('roaming:edit.unsupported', { names: ftUnsupported.join(sep) })} />
        ) : null}

        <ListSection title={t('roaming:edit.members')}>
          {group.members.map((m) => (
            <ListRow
              key={`${m.routerId}/${m.network.section}`}
              title={t('roaming:edit.member', { name: m.routerName, band: bandLabel(t, m.band) })}
              subtitle={t('roaming:edit.memberState', {
                encryption: encryptionLabel(t, m.network.encryption),
                ft: onOff(m.network.ft),
                md: m.network.mobilityDomain ?? t('roaming:edit.mdDefault'),
                rrm: onOff(m.network.rrm),
                btm: onOff(m.network.btm),
              })}
              icon="accessPoint"
              testID={`roaming-member-${m.routerId}-${m.network.section}`}
            />
          ))}
        </ListSection>

        {group.issues.length ? (
          <ListSection title={t('roaming:edit.issues')}>
            {group.issues.map((i) => (
              <ListRow
                key={i}
                title={t(`roaming:issue.${i}`)}
                icon="warning"
                iconColor={colors.warning}
                testID={`roaming-issue-${i}`}
              />
            ))}
            {networkIssue ? (
              <ListRow
                title={t('roaming:issue.openNetwork', { name: first.routerName })}
                icon="edit"
                chevron
                onPress={() => nav.push(networkLink)}
                testID="roaming-open-network"
              />
            ) : null}
          </ListSection>
        ) : null}

        <ListSection title={t('roaming:edit.settings')} footer={t('roaming:edit.ftHint')}>
          <ListRow
            title={t('roaming:edit.ft')}
            icon="sync"
            switchValue={target.ft}
            onSwitch={(ft) => set({ ft })}
            disabled={ftUnsupported.length > 0 && !target.ft}
            testID="roaming-ft"
          />
        </ListSection>
        {target.ft ? (
          <>
            <GlassCard>
              <TextField
                label={t('roaming:edit.md')}
                value={md}
                onChangeText={setMd}
                placeholder={t('roaming:edit.mdDefault')}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={4}
                error={showIssues && !mdValid ? t('roaming:edit.mdInvalid') : undefined}
                testID="roaming-md"
              />
            </GlassCard>
            <ListSection footer={`${t('roaming:edit.mdHint')} ${t('roaming:edit.overDsHint')} ${t('roaming:edit.generateLocalHint')}`}>
              <ListRow
                title={t('roaming:edit.overDs')}
                switchValue={target.ftOverDs}
                onSwitch={(ftOverDs) => set({ ftOverDs })}
                testID="roaming-overds"
              />
              <ListRow
                title={t('roaming:edit.generateLocal')}
                switchValue={target.ftPskGenerateLocal}
                onSwitch={(ftPskGenerateLocal) => set({ ftPskGenerateLocal })}
                testID="roaming-generate-local"
              />
            </ListSection>
          </>
        ) : null}
        <ListSection footer={`${t('roaming:edit.kvHint')} ${t('roaming:edit.settingsFooter')}`}>
          <ListRow
            title={t('roaming:edit.rrm')}
            icon="antenna"
            switchValue={target.rrm}
            onSwitch={(rrm) => set({ rrm })}
            testID="roaming-rrm"
          />
          <ListRow
            title={t('roaming:edit.btm')}
            icon="route"
            switchValue={target.btm}
            onSwitch={(btm) => set({ btm })}
            testID="roaming-btm"
          />
        </ListSection>

        <GlassButton
          label={t('roaming:edit.recommended')}
          onPress={() => {
            const r = recommendedTarget(group);
            setTarget(r);
            setMd(r.mobilityDomain ?? '');
          }}
          testID="roaming-recommended"
        />
        <GlassButton
          label={t('roaming:edit.apply')}
          variant="primary"
          loading={groupApply.busy}
          disabled={groupApply.busy}
          onPress={save}
          testID="roaming-apply"
        />
      </Screen>
      <RiskConfirm
        visible={confirming}
        level="medium"
        disruptive
        title={t('roaming:edit.confirmTitle')}
        consequences={[
          t('roaming:edit.consequenceRouters', { count: plan.length }),
          t('roaming:edit.consequenceRestart', { ssid: group.ssid }),
          t('roaming:edit.consequenceRollback'),
        ]}
        confirmLabel={t('common:confirm')}
        onConfirm={() => void apply()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
});
