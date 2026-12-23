import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import {
  isProxyPlugin,
  PROXY_FEATURES,
  PROXY_SERVICES,
  type Delays,
  type ProxyGroup,
  type ProxyPlugin,
  type ProxyStatus,
} from '@/api/services/proxy';
import { FeatureGate } from '@/features/capabilities/FeatureGate';
import { delayLabel, modeLabel, nodeSubtitle, pluginName } from '@/features/proxy/present';
import { ProxyStatusCard } from '@/features/proxy/ProxyStatusCard';
import { useProxyActions } from '@/features/proxy/useProxyActions';
import { ConnectionBanner } from '@/features/routers/ConnectionBanner';
import { useProxyConfigs, useProxyLog, useProxyMutation, useProxyNodes, useProxyStatus } from '@/hooks/proxy-queries';
import { useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { describeError } from '@/ui/errorText';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { SelectSheet } from '@/ui/SelectSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';

/** One proxy plugin: state, mode, node choice (OpenClash: per proxy group), config file and log. */
export default function ProxyPluginScreen() {
  const t = useT();
  const { plugin } = useLocalSearchParams<{ plugin: string }>();
  if (!isProxyPlugin(plugin)) {
    return (
      <Screen title={t('proxy:title')}>
        <EmptyState icon="shield" title={t('proxy:noneDetected')} />
      </Screen>
    );
  }
  return <PluginDetail plugin={plugin} />;
}

function PluginDetail({ plugin }: { plugin: ProxyPlugin }) {
  const t = useT();
  const status = useProxyStatus(plugin);
  const nodes = useProxyNodes(plugin);
  const actions = useProxyActions(plugin);
  const [sheet, setSheet] = useState<'mode' | 'config' | null>(null);
  const configs = useProxyConfigs(plugin);
  const s = status.data;

  return (
    <>
      <Screen
        title={pluginName(t, plugin)}
        onRefresh={() => Promise.all([status.refetch(), nodes.refetch()])}
        top={s ? <ConnectionBanner error={status.error} onRetry={() => void status.refetch()} /> : null}>
        <FeatureGate feature={PROXY_FEATURES[plugin]} icon="shield">
          {s ? (
            <>
              <ProxyStatusCard plugin={plugin} status={s} actions={actions} />
              <Settings plugin={plugin} status={s} onPick={setSheet} disabled={actions.busy} />
              <Nodes plugin={plugin} status={s} groups={nodes.data?.groups} unavailable={nodes.data?.unavailable} />
              <LogViewer plugin={plugin} />
            </>
          ) : status.isError ? (
            <ErrorState error={status.error} onRetry={() => void status.refetch()} />
          ) : (
            <View style={styles.loading}>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} height={52} radius={14} />
              ))}
            </View>
          )}
        </FeatureGate>
      </Screen>
      {actions.confirm}
      {s ? (
        <SelectSheet
          visible={sheet === 'mode'}
          title={t('proxy:mode')}
          options={s.modes.map((m) => ({ value: m, label: modeLabel(t, plugin, m) }))}
          value={s.mode ?? ''}
          onSelect={(mode) => {
            setSheet(null);
            if (mode === s.mode) return;
            actions.run({
              run: (conn) => PROXY_SERVICES[plugin].setMode(conn, mode),
              done: t('proxy:switched', { name: modeLabel(t, plugin, mode) }),
            });
          }}
          onCancel={() => setSheet(null)}
        />
      ) : null}
      {s ? (
        <SelectSheet
          visible={sheet === 'config'}
          title={t('proxy:chooseConfig')}
          options={(configs.data ?? []).map((c) => ({ value: c, label: c }))}
          value={s.config ?? ''}
          onSelect={(config) => {
            setSheet(null);
            if (config === s.config) return;
            actions.run({
              run: (conn) => PROXY_SERVICES[plugin].selectConfig!(conn, config),
              done: t('proxy:switched', { name: config }),
            });
          }}
          onCancel={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}

function Settings({
  plugin,
  status,
  onPick,
  disabled,
}: {
  plugin: ProxyPlugin;
  status: ProxyStatus;
  onPick(sheet: 'mode' | 'config'): void;
  disabled: boolean;
}) {
  const t = useT();
  const editable = status.modes.length > 0;
  return (
    <ListSection>
      <ListRow
        title={t('proxy:mode')}
        value={modeLabel(t, plugin, status.mode)}
        chevron={editable}
        onPress={editable ? () => onPick('mode') : undefined}
        disabled={disabled}
        testID="proxy-mode"
      />
      {PROXY_SERVICES[plugin].selectConfig ? (
        <ListRow
          title={t('proxy:config')}
          value={status.config ?? '—'}
          chevron
          onPress={() => onPick('config')}
          disabled={disabled}
          testID="proxy-config"
        />
      ) : null}
      {status.operationMode ? <ListRow title={t('proxy:operationMode')} value={status.operationMode} /> : null}
    </ListSection>
  );
}

function Nodes({
  plugin,
  status,
  groups,
  unavailable,
}: {
  plugin: ProxyPlugin;
  status: ProxyStatus;
  groups?: ProxyGroup[];
  unavailable?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const { colors } = useTheme();
  const service = PROXY_SERVICES[plugin];
  const [showHosts, setShowHosts] = useState(false);
  const [delays, setDelays] = useState<Delays>({});
  const select = useProxyMutation(plugin, (conn, a: { id: string; group: string; name: string }) =>
    service.selectNode(conn, a.id, a.group),
  );
  const test = useProxyMutation(plugin, (conn, group: string) => service.testLatency!(conn, group));
  const clash = plugin === 'openclash';

  if (!groups) {
    return <Skeleton height={52} radius={14} />;
  }
  if (unavailable) {
    return <EmptyState icon="shield" title={t('proxy:controllerUnavailable')} />;
  }
  const hasHosts = groups.some((g) => g.nodes.some((n) => n.host));
  if (!groups.some((g) => g.nodes.length)) return <EmptyState icon="shield" title={t('proxy:noNodes')} />;

  return (
    <>
      {hasHosts ? (
        <ListSection>
          <ListRow
            title={t('proxy:showHosts')}
            icon={showHosts ? 'eye' : 'eyeOff'}
            switchValue={showHosts}
            onSwitch={setShowHosts}
          />
        </ListSection>
      ) : null}
      {groups.map((g) => (
        <View key={g.name} style={styles.group}>
          <ListSection
            title={clash ? g.name : t('proxy:nodes')}
            footer={
              clash ? t('proxy:groupType', { type: g.type }) : t('proxy:nodesHint', { name: pluginName(t, plugin) })
            }>
            {g.nodes.map((n) => {
              const selected = g.now === n.id;
              const delay = n.id in delays ? delays[n.id] : n.delayMs;
              return (
                <ListRow
                  key={n.id}
                  title={n.name}
                  subtitle={nodeSubtitle(n, showHosts)}
                  value={delayLabel(t, delay)}
                  right={selected ? <Icon name="check" size={18} color={colors.accent} /> : undefined}
                  disabled={select.isPending || (!g.selectable && !selected)}
                  onPress={
                    g.selectable && !selected
                      ? () =>
                          select.mutate(
                            { id: n.id, group: g.name, name: n.name },
                            {
                              onSuccess: () => toast(t('proxy:switched', { name: n.name })),
                              onError: (e) => toast(describeError(t, e).title, 'error'),
                            },
                          )
                      : undefined
                  }
                  testID={`proxy-node-${g.name}/${n.id}`}
                />
              );
            })}
          </ListSection>
          {service.testLatency && status.running ? (
            <GlassButton
              label={t('proxy:testLatency')}
              icon="speed"
              compact
              loading={test.isPending && test.variables === g.name}
              disabled={test.isPending}
              onPress={() =>
                test.mutate(g.name, {
                  onSuccess: (r) => setDelays((d) => ({ ...d, ...r })),
                  onError: (e) => toast(describeError(t, e).title, 'error'),
                })
              }
              testID={`proxy-test-${g.name}`}
            />
          ) : null}
        </View>
      ))}
    </>
  );
}

function LogViewer({ plugin }: { plugin: ProxyPlugin }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const log = useProxyLog(plugin, open);
  const scroll = useRef<ScrollView>(null);
  return (
    <View style={styles.group}>
      <GlassButton
        label={open ? t('proxy:hideLog') : t('proxy:showLog')}
        icon="logs"
        onPress={() => setOpen((v) => !v)}
        testID="proxy-log-toggle"
      />
      {open ? (
        <GlassCard title={t('proxy:log')}>
          {log.data ? (
            <ScrollView
              ref={scroll}
              style={styles.log}
              nestedScrollEnabled
              onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
              <ScrollView horizontal>
                <AppText variant="mono" selectable testID="proxy-log">
                  {log.data.length ? log.data.join('\n') : t('proxy:logEmpty')}
                </AppText>
              </ScrollView>
            </ScrollView>
          ) : log.isError ? (
            <ErrorState error={log.error} onRetry={() => void log.refetch()} />
          ) : (
            <Skeleton height={120} radius={14} />
          )}
        </GlassCard>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.s },
  group: { gap: spacing.s },
  log: { maxHeight: 360 },
});
