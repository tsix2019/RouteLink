import { useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { AgentInfo } from '@/api/services/agent';
import { hasWanAddresses } from '@/api/services/agent-diag';
import { TIMELINE_MAX } from '@/api/services/timeline';
import { AgentGate } from '@/features/agent/AgentGate';
import {
  buildRows,
  dayRange,
  filterItems,
  TIMELINE_GROUPS,
  toItems,
  type TimelineGroup,
} from '@/features/timeline/model';
import { dayLabel } from '@/features/timeline/text';
import { TimelineSection } from '@/features/timeline/TimelineSection';
import { useDeviceLabels } from '@/features/traffic/labels';
import { useAgentDevices, useRefreshTimeline, useTimeline, useWanAddresses } from '@/hooks/agent-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { SelectSheet, type SelectOption } from '@/ui/SelectSheet';
import { spacing } from '@/ui/theme/tokens';

const ALL = 'all';
type GroupChoice = TimelineGroup | typeof ALL;
/** Rows rendered at first and per "show more": the list is not virtualised. */
const PAGE_ROWS = 150;

/** Unified timeline (design E): one day of the plugin's events and outages, by group and device. */
export default function Timeline() {
  const t = useT();
  const params = useLocalSearchParams<{ mac?: string }>();
  const [now, setNow] = useState(() => new Date());
  const refresh = useRefreshTimeline();
  const mac = params.mac ? decodeURIComponent(params.mac) : null;
  return (
    <Screen
      title={t('timeline:title')}
      onRefresh={() => {
        setNow(new Date());
        return refresh();
      }}>
      <AgentGate>{(info) => <Content info={info} now={now} initialMac={mac} />}</AgentGate>
    </Screen>
  );
}

function Content({ info, now, initialMac }: { info: AgentInfo; now: Date; initialMac: string | null }) {
  const t = useT();
  const lang = useLang();
  const label = useDeviceLabels();
  const devices = useAgentDevices(true).data;
  const [offset, setOffset] = useState(0);
  const [group, setGroup] = useState<GroupChoice>(ALL);
  const [mac, setMac] = useState(initialMac);
  const [picker, setPicker] = useState<'group' | 'device' | null>(null);
  const [shown, setShown] = useState(PAGE_ROWS);
  const { start, end } = dayRange(offset, now);
  // The plugin keeps events for `event_days`: older days would only come back empty.
  const oldest = Math.max(1, info.retention.eventDays || 90) - 1;
  const timeline = useTimeline({
    start,
    end,
    mac: mac ?? undefined,
    outages: info.capabilities.includes('latency'),
  });
  const data = timeline.data;
  // only when the day has an address change to show
  const wanAddresses = useWanAddresses(hasWanAddresses(info) && !!data?.events.some((e) => e.type === 'wan_address'));
  const rows = useMemo(
    () =>
      data
        ? buildRows(filterItems(toItems(data.events, data.outages, data.foldOutages), { group: group === ALL ? undefined : group }))
        : null,
    [data, group],
  );

  // Quotas and anomaly detection only on plugins that have them.
  const groups = TIMELINE_GROUPS.filter(
    (g) =>
      (g !== 'limits' || info.capabilities.includes('quotas')) &&
      (g !== 'anomaly' || info.capabilities.includes('anomaly')),
  );
  const groupOptions: SelectOption<GroupChoice>[] = [
    { value: ALL, label: t('timeline:group.all') },
    ...groups.map((g) => ({ value: g, label: t(`timeline:group.${g}`) })),
  ];
  const deviceOptions: SelectOption<string>[] = [
    { value: ALL, label: t('timeline:filter.allDevices') },
    ...(devices ?? [])
      .map((d) => ({ value: d.mac, label: label(d.mac).name, detail: d.mac }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const go = (next: number) => {
    setOffset(next);
    setShown(PAGE_ROWS);
  };

  return (
    <>
      <ListSection>
        <ListRow
          icon="filter"
          title={t('timeline:filter.group')}
          value={t(`timeline:group.${group}`)}
          chevron
          onPress={() => setPicker('group')}
          testID="timeline-group"
        />
        <ListRow
          icon="devices"
          title={t('timeline:filter.device')}
          value={mac ? label(mac).name : t('timeline:filter.allDevices')}
          chevron
          onPress={() => setPicker('device')}
          testID="timeline-device"
        />
      </ListSection>

      <View style={styles.dayBar}>
        <GlassButton
          icon="chevronLeft"
          label={t('timeline:day.earlier')}
          compact
          disabled={offset >= oldest}
          onPress={() => go(offset + 1)}
          testID="timeline-earlier"
        />
        <AppText variant="headline" align="center" style={styles.day}>
          {dayLabel(t, start, offset, lang)}
        </AppText>
        <GlassButton
          icon="chevronRight"
          label={t('timeline:day.later')}
          compact
          disabled={offset === 0}
          onPress={() => go(offset - 1)}
          testID="timeline-later"
        />
      </View>

      {timeline.isError ? (
        <ErrorState error={timeline.error} onRetry={() => void timeline.refetch()} />
      ) : rows && data ? (
        <TimelineSection
          rows={rows.slice(0, shown)}
          names={!mac}
          wanAddresses={wanAddresses.data}
          empty={t('timeline:empty')}
          footer={data.truncated ? t('timeline:truncated', { n: TIMELINE_MAX }) : undefined}>
          {rows.length > shown ? (
            <ListRow
              key="more"
              title={t('timeline:showMore', { n: Math.min(PAGE_ROWS, rows.length - shown) })}
              onPress={() => setShown(shown + PAGE_ROWS)}
              testID="timeline-more"
            />
          ) : null}
        </TimelineSection>
      ) : (
        <Skeleton height={240} radius={16} />
      )}

      <SelectSheet
        visible={picker === 'group'}
        title={t('timeline:filter.group')}
        options={groupOptions}
        value={group}
        onSelect={(g) => {
          setPicker(null);
          setGroup(g);
          setShown(PAGE_ROWS);
        }}
        onCancel={() => setPicker(null)}
      />
      <SelectSheet
        visible={picker === 'device'}
        title={t('timeline:filter.device')}
        options={deviceOptions}
        value={mac ?? ALL}
        onSelect={(v) => {
          setPicker(null);
          setMac(v === ALL ? null : v);
          setShown(PAGE_ROWS);
        }}
        onCancel={() => setPicker(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  dayBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  day: { flex: 1 },
});
