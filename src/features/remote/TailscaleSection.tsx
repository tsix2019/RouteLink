import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RouterConnection } from '@/api/connection/types';
import {
  lanSubnets,
  setTailscaleAutostart,
  setTailscaleLan,
  setTailscaleRoutes,
  setTailscaleRunning,
  tailscaleConnect,
  viaTailscale,
  type TailscalePeer,
  type TailscaleStatus,
} from '@/api/services/remote';
import { InfoLine } from '@/features/proxy/InfoLine';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useInterfaces } from '@/hooks/router-queries';
import { useLang, useT, type AppT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { ListRow, ListSection } from '@/ui/ListSection';
import { StatusDot } from '@/ui/Status';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { Toggle } from '@/ui/Toggle';
import { formatDayTime } from '@/utils/dates';

import { tailscaleDot } from './present';
import type { RemoteActions } from './useRemoteActions';

interface Props {
  query: { data?: TailscaleStatus; error: unknown; isError: boolean; refetch(): unknown };
  actions: RemoteActions;
}

function peerSubtitle(t: AppT, lang: ReturnType<typeof useLang>, p: TailscalePeer): string {
  const parts = [p.ips[0], p.os];
  if (p.exitNode) parts.push(t('remote:tailscale.usingExitNode'));
  else if (p.exitNodeOption) parts.push(t('remote:tailscale.offersExitNode'));
  if (!p.online && p.lastSeen) {
    const at = Date.parse(p.lastSeen);
    if (Number.isFinite(at)) parts.push(t('remote:tailscale.lastSeen', { time: formatDayTime(at / 1000, lang) }));
  }
  return parts.filter(Boolean).join(' · ');
}

/** Tailscale: daemon and login state, this node, routes / exit node and the peers. */
export function TailscaleSection({ query, actions }: Props) {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const { router } = useActiveRouter();
  const interfaces = useInterfaces();
  const [loginUrl, setLoginUrl] = useState<string>();
  const s = query.data;

  if (!s) {
    return query.isError ? (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <Skeleton height={180} radius={22} />
    );
  }

  const via = viaTailscale(router?.baseUrl ?? '', s);
  const viaLine = via ? [t('remote:viaThis', { name: 'Tailscale' })] : [];
  const running = s.running !== false && s.state !== 'daemon-stopped';
  const lan = lanSubnets(interfaces.data ?? []);
  const lanOn = lan.length > 0 && lan.every((r) => s.advertiseRoutes?.includes(r));
  const lanPending = lanOn && lan.some((r) => !s.approvedRoutes.includes(r));
  const url = s.authUrl ?? loginUrl;
  const online = s.peers.filter((p) => p.online).length;

  const setRunning = (on: boolean) => {
    const action = { run: (c: RouterConnection) => setTailscaleRunning(c, on), done: t('remote:saved') };
    if (on) actions.run(action);
    else
      actions.ask({
        ...action,
        title: t('remote:tailscale.confirmStop'),
        consequences: [t('remote:tailscale.consequenceStop'), ...viaLine],
      });
  };

  const setLan = (on: boolean) => {
    const action = { run: (c: RouterConnection) => setTailscaleLan(c, s, on), done: t('remote:saved') };
    if (on) actions.run(action);
    else
      actions.ask({ ...action, title: t('remote:tailscale.confirmLanOff'), consequences: [t('remote:tailscale.consequenceLanOff')] });
  };

  const setExit = (on: boolean) => {
    const action = {
      run: (c: RouterConnection) => setTailscaleRoutes(c, s.advertiseRoutes ?? [], on),
      done: t('remote:saved'),
    };
    if (on) actions.run(action);
    else
      actions.ask({ ...action, title: t('remote:tailscale.confirmExitOff'), consequences: [t('remote:tailscale.consequenceExitOff')] });
  };

  const connect = () =>
    actions.run({
      run: (c) => tailscaleConnect(c, s),
      onDone: (u: string | undefined) => {
        setLoginUrl(u);
        if (!u) toast(t('remote:tailscale.connected'));
      },
    });

  const routesKnown = s.advertiseRoutes !== undefined;
  const loggedIn = s.state === 'running' || s.state === 'needs-approval' || s.state === 'starting';

  return (
    <>
      <GlassCard contentStyle={styles.card} testID="remote-tailscale">
        <View style={styles.row}>
          <StatusDot status={tailscaleDot(s.state)} />
          <View style={styles.flex}>
            <AppText variant="headline">Tailscale</AppText>
            <AppText variant="footnote" tone="secondary" testID="remote-tailscale-state">
              {t(`remote:tailscale.state.${s.state}`)}
            </AppText>
          </View>
          <Toggle
            value={running}
            onValueChange={setRunning}
            disabled={actions.busy}
            accessibilityLabel={t('remote:tailscale.service')}
          />
        </View>
        {loggedIn ? (
          <View style={styles.lines}>
            {s.hostName ? <InfoLine label={t('remote:tailscale.node')} value={s.hostName} /> : null}
            {s.ips[0] ? <InfoLine label={t('remote:tailscale.ip')} value={s.ips[0]} /> : null}
            {s.ips[1] ? <InfoLine label={t('remote:tailscale.ip6')} value={s.ips[1]} /> : null}
            {s.dnsName ? <InfoLine label={t('remote:tailscale.dnsName')} value={s.dnsName} /> : null}
            {s.tailnet ? <InfoLine label={t('remote:tailscale.tailnet')} value={s.tailnet} /> : null}
            {s.version ? <InfoLine label={t('remote:version')} value={s.version} /> : null}
          </View>
        ) : null}
        {s.state === 'needs-approval' ? (
          <AppText variant="footnote" tone="secondary">
            {t('remote:tailscale.approvalHint')}
          </AppText>
        ) : null}
        {s.state === 'needs-login' || s.state === 'off' ? (
          url && s.state === 'needs-login' ? (
            <View style={styles.lines}>
              <AppText variant="footnote" tone="secondary">
                {t('remote:tailscale.loginHint')}
              </AppText>
              <AppText variant="subhead" selectable testID="remote-tailscale-url">
                {url}
              </AppText>
              <View style={styles.buttons}>
                <GlassButton
                  label={t('remote:tailscale.openLogin')}
                  icon="link"
                  compact
                  variant="primary"
                  style={styles.flex}
                  onPress={() => void WebBrowser.openBrowserAsync(url)}
                  testID="remote-tailscale-open"
                />
                <GlassButton
                  label={t('remote:copy')}
                  icon="copy"
                  compact
                  style={styles.flex}
                  onPress={() => void Clipboard.setStringAsync(url).then(() => toast(t('copied')))}
                  testID="remote-tailscale-copy"
                />
              </View>
            </View>
          ) : (
            <GlassButton
              label={s.state === 'off' ? t('remote:tailscale.connect') : t('remote:tailscale.login')}
              icon="link"
              compact
              variant="primary"
              disabled={actions.busy}
              onPress={connect}
              testID="remote-tailscale-login"
            />
          )
        ) : null}
        {s.health.length ? (
          <AppText variant="footnote" tone="secondary">
            {s.health.join('\n')}
          </AppText>
        ) : null}
      </GlassCard>

      <ListSection
        title={t('remote:tailscale.settings')}
        footer={routesKnown || !running ? t('remote:tailscale.routesFooter') : t('remote:tailscale.routesUnknown')}>
        <ListRow
          title={t('remote:autostart')}
          icon="power"
          switchValue={!!s.autostart}
          onSwitch={(on) =>
            actions.run({ run: (c) => setTailscaleAutostart(c, on), done: t('remote:saved') })
          }
          disabled={actions.busy || s.autostart === undefined}
          testID="remote-tailscale-autostart"
        />
        {running && loggedIn && routesKnown ? (
          <ListRow
            title={t('remote:tailscale.advertiseLan')}
            subtitle={
              lan.length
                ? [lan.join(', '), lanPending ? t('remote:tailscale.awaitingApproval') : null].filter(Boolean).join(' · ')
                : t('remote:tailscale.noLan')
            }
            icon="route"
            switchValue={lanOn}
            onSwitch={setLan}
            disabled={actions.busy || !lan.length}
            testID="remote-tailscale-lan"
          />
        ) : null}
        {running && loggedIn && routesKnown ? (
          <ListRow
            title={t('remote:tailscale.exitNode')}
            subtitle={t('remote:tailscale.exitNodeHint')}
            icon="globe"
            switchValue={!!s.advertiseExitNode}
            onSwitch={setExit}
            disabled={actions.busy}
            testID="remote-tailscale-exit"
          />
        ) : null}
      </ListSection>

      {s.peers.length ? (
        <ListSection title={t('remote:tailscale.peers', { online, total: s.peers.length })}>
          {s.peers.map((p) => (
            <ListRow
              key={p.id}
              title={p.name}
              subtitle={peerSubtitle(t, lang, p)}
              left={<StatusDot status={p.online ? 'online' : 'offline'} />}
              testID={`remote-peer-${p.name}`}
            />
          ))}
        </ListSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.m },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  flex: { flex: 1 },
  lines: { gap: spacing.xs },
  buttons: { flexDirection: 'row', gap: spacing.s },
});
