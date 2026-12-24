import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { SteeringDaemon } from '@/api/services/roaming';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { ssidGroups, type RoamState, type SsidGroup } from '@/features/roaming/consistency';
import { apRadios, suggestions, WEAK_SIGNAL, type ApRadio, type Suggestion } from '@/features/roaming/overview';
import { useGroupRoaming, type RouterRoamingQuery } from '@/features/roaming/useRoamingStatus';
import { bandLabel } from '@/features/wireless/labels';
import { useClients } from '@/hooks/router-queries';
import { useT, type AppT } from '@/i18n';
import { Banner, EmptyState, Skeleton } from '@/ui/Feedback';
import type { IconName } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { Badge } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

/**
 * Roaming and mesh across the network group: which SSIDs roam well, each AP's channel and load, which
 * device is on which AP, suggestions, and the mesh / band-steering status (shown, not configured).
 */
export default function Roaming() {
  const t = useT();
  const nav = useRouter();
  const { router: active } = useActiveRouter();
  const { routers, refetch } = useGroupRoaming();
  const clients = useClients();

  const groups = ssidGroups(routers);
  const radios = apRadios(routers, clients.data ?? [], active?.id ?? '');
  const tips = suggestions(routers, radios, groups);
  const loading = !routers.some((r) => r.status) && routers.some((r) => r.isLoading);
  const unreachable = routers.filter((r) => r.needsPassword || (r.error && !r.status));

  const openSsid = (ssid: string) => nav.push(`/wireless/roaming/${encodeURIComponent(ssid)}`);

  return (
    <Screen
      title={t('roaming:title')}
      onRefresh={() => {
        refetch();
        void clients.refetch();
      }}>
      {unreachable.map((r) => (
        <Banner key={r.routerId} tone="warning" text={t('roaming:unreachable', { name: r.name })} />
      ))}
      {loading ? (
        <View style={styles.loading}>
          <Skeleton height={96} radius={22} />
          <Skeleton height={160} radius={22} />
        </View>
      ) : !routers.some((r) => r.status?.networks.length) ? (
        <EmptyState icon="wifiOff" title={t('roaming:empty')} />
      ) : (
        <>
          <ListSection title={t('roaming:suggestions.section')}>
            {tips.length ? (
              tips.map((s, i) => (
                <SuggestionRow key={i} s={s} onSsid={openSsid} onChannels={() => nav.push('/wireless/tools/channels')} />
              ))
            ) : (
              <ListRow title={t('roaming:suggestions.none')} icon="check" disabled testID="roaming-no-suggestions" />
            )}
          </ListSection>

          <ListSection title={t('roaming:ssids.section')} footer={t('roaming:ssids.footer')}>
            {groups.length ? (
              groups.map((g) => <SsidRow key={g.ssid} g={g} onPress={() => openSsid(g.ssid)} />)
            ) : (
              <ListRow title={t('roaming:ssids.none')} disabled />
            )}
          </ListSection>

          <ListSection title={t('roaming:aps.section')}>
            {radios.map((r) => (
              <ApRow key={r.key} r={r} />
            ))}
          </ListSection>

          {routers.map((r) => (
            <ClientsSection key={r.routerId} name={r.name} radios={radios.filter((x) => x.routerId === r.routerId)} />
          ))}

          <MeshSection routers={routers} />
        </>
      )}
    </Screen>
  );
}

const stateLabel = (t: AppT, s: RoamState) => t(`roaming:ssids.${s}`);

function SsidRow({ g, onPress }: { g: SsidGroup; onPress: () => void }) {
  const t = useT();
  const { colors } = useTheme();
  const ok = !g.issues.length;
  return (
    <ListRow
      title={g.ssid}
      subtitle={[
        t('roaming:ssids.aps', { count: g.members.length }),
        t('roaming:ssids.state', { ft: stateLabel(t, g.ft), rrm: stateLabel(t, g.rrm), btm: stateLabel(t, g.btm) }),
      ].join(' · ')}
      icon={ok ? 'wifi' : 'warning'}
      iconColor={ok ? colors.success : colors.warning}
      badges={
        <Badge
          label={ok ? t('roaming:ssids.ok') : t('roaming:ssids.issues', { count: g.issues.length })}
          tone={ok ? 'success' : 'warning'}
        />
      }
      chevron
      onPress={onPress}
      testID={`roaming-ssid-${g.ssid}`}
    />
  );
}

function suggestionText(t: AppT, s: Suggestion): string {
  const sep = t('wifitools:separator');
  switch (s.kind) {
    case 'same-channel':
      return t('roaming:suggestions.same-channel', { aps: s.aps.join(sep), channel: s.channel, band: bandLabel(t, s.band) });
    case 'overlap':
      return t('roaming:suggestions.overlap', {
        a: s.aps[0],
        b: s.aps[1],
        ca: s.channels[0],
        cb: s.channels[1],
        band: bandLabel(t, s.band),
      });
    case 'weak-clients':
      return t('roaming:suggestions.weak-clients', { ap: s.ap, count: s.count });
    case 'unbalanced':
      return t('roaming:suggestions.unbalanced', s);
    case 'roaming-mismatch':
    case 'enable-fast-roaming':
      return t(`roaming:suggestions.${s.kind}`, { ssid: s.ssid });
    case 'add-steering':
      return t('roaming:suggestions.add-steering');
    case 'steering-conflict':
      return t('roaming:suggestions.steering-conflict', { names: s.names.map((n) => t(`roaming:mesh.${n}`)).join(sep) });
  }
}

const SUGGESTION_ICON: Record<Suggestion['kind'], IconName> = {
  'same-channel': 'chart',
  overlap: 'chart',
  'weak-clients': 'antenna',
  unbalanced: 'accessPoint',
  'roaming-mismatch': 'warning',
  'enable-fast-roaming': 'sync',
  'add-steering': 'route',
  'steering-conflict': 'warning',
};

function SuggestionRow({ s, onSsid, onChannels }: { s: Suggestion; onSsid(ssid: string): void; onChannels(): void }) {
  const t = useT();
  const { colors } = useTheme();
  const onPress =
    s.kind === 'same-channel' || s.kind === 'overlap'
      ? onChannels
      : s.kind === 'roaming-mismatch' || s.kind === 'enable-fast-roaming'
        ? () => onSsid(s.ssid)
        : undefined;
  return (
    <ListRow
      title={suggestionText(t, s)}
      icon={SUGGESTION_ICON[s.kind]}
      iconColor={s.kind === 'roaming-mismatch' || s.kind === 'steering-conflict' ? colors.warning : colors.accent}
      chevron={!!onPress}
      onPress={onPress}
      testID={`roaming-tip-${s.kind}${'ssid' in s ? `-${s.ssid}` : ''}`}
    />
  );
}

function ApRow({ r }: { r: ApRadio }) {
  const t = useT();
  const channel = r.channel
    ? t('roaming:aps.channel', { channel: r.channel, width: r.width })
    : t('roaming:aps.channelAuto');
  return (
    <ListRow
      title={`${r.routerName} · ${bandLabel(t, r.band)}`}
      subtitle={[
        r.disabled ? t('roaming:aps.off') : channel,
        r.avgSignal !== undefined ? t('roaming:aps.avg', { signal: r.avgSignal }) : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      value={r.disabled ? undefined : t('roaming:aps.clients', { count: r.clients.length })}
      icon="accessPoint"
      testID={`roaming-ap-${r.key}`}
    />
  );
}

function ClientsSection({ name, radios }: { name: string; radios: ApRadio[] }) {
  const t = useT();
  const { colors } = useTheme();
  const rows = radios.flatMap((r) => r.clients.map((c) => ({ ...c, band: r.band, key: `${r.key}/${c.mac}` })));
  if (!radios.length) return null;
  return (
    <ListSection title={t('roaming:clients.section', { name })}>
      {rows.length ? (
        rows.map((c) => {
          const weak = c.signal !== undefined && c.signal < WEAK_SIGNAL;
          return (
            <ListRow
              key={c.key}
              title={c.name}
              subtitle={[bandLabel(t, c.band), weak ? t('roaming:clients.weak') : null].filter(Boolean).join(' · ')}
              value={c.signal !== undefined ? t('roaming:clients.signal', { signal: c.signal }) : undefined}
              icon="antenna"
              iconColor={weak ? colors.warning : colors.success}
              testID={`roaming-client-${c.mac}`}
            />
          );
        })
      ) : (
        <ListRow title={t('roaming:clients.none')} disabled />
      )}
    </ListSection>
  );
}

function steeringRow(t: AppT, router: string, d: SteeringDaemon) {
  const name = `${router} · ${t(`roaming:mesh.${d.name}`)}`;
  return {
    title: d.running ? t('roaming:mesh.running', { name }) : t('roaming:mesh.installed', { name }),
    subtitle:
      d.running && d.nodes !== undefined
        ? d.clients !== undefined
          ? t('roaming:mesh.nodes', { nodes: d.nodes, peers: d.peers ?? 0, clients: d.clients })
          : t('roaming:mesh.nodesShort', { nodes: d.nodes, peers: d.peers ?? 0 })
        : undefined,
  };
}

function MeshSection({ routers }: { routers: RouterRoamingQuery[] }) {
  const t = useT();
  const { colors } = useTheme();
  const meshes = routers.flatMap((r) => (r.status?.mesh ?? []).map((m) => ({ router: r.name, routerId: r.routerId, m })));
  const steering = routers.flatMap((r) =>
    (r.status?.steering ?? []).filter((d) => d.installed).map((d) => ({ router: r.name, routerId: r.routerId, d })),
  );
  return (
    <ListSection title={t('roaming:mesh.section')} footer={t('roaming:mesh.footer')}>
      {meshes.length ? (
        meshes.map(({ router, routerId, m }) => {
          const best = m.peers.length ? Math.max(...m.peers.map((p) => p.signal)) : undefined;
          const where = { name: router, band: bandLabel(t, m.band) };
          return (
            <ListRow
              key={`${routerId}/${m.section}`}
              title={t('roaming:mesh.network', { id: m.meshId || m.section })}
              subtitle={
                !m.up
                  ? t('roaming:mesh.down', where)
                  : best !== undefined
                    ? t('roaming:mesh.peerSignal', { ...where, signal: best })
                    : t('roaming:mesh.noPeers', where)
              }
              value={m.up ? t('roaming:mesh.peers', { count: m.peers.length }) : undefined}
              icon="network"
              iconColor={m.up && m.peers.length ? colors.success : colors.textTertiary}
              testID={`roaming-mesh-${routerId}-${m.section}`}
            />
          );
        })
      ) : (
        <ListRow title={t('roaming:mesh.noMesh')} subtitle={t('roaming:mesh.noMeshHint')} icon="network" disabled />
      )}
      {steering.length ? (
        steering.map(({ router, routerId, d }) => (
          <ListRow
            key={`${routerId}/${d.name}`}
            {...steeringRow(t, router, d)}
            icon="route"
            iconColor={d.running ? colors.success : colors.textTertiary}
            testID={`roaming-steering-${routerId}-${d.name}`}
          />
        ))
      ) : (
        <ListRow title={t('roaming:mesh.noSteering')} subtitle={t('roaming:mesh.noSteeringHint')} icon="route" disabled />
      )}
    </ListSection>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
});
