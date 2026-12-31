import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import type { AgentInfo } from '@/api/services/agent';
import { hasWanAddresses } from '@/api/services/agent-diag';
import { useDeviceLabels } from '@/features/traffic/labels';
import { useAgentStatus, useRecentTimeline, useWanAddresses } from '@/hooks/agent-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

import { buildRows, toItems } from './model';
import { describeRow, rowLook, rowTime } from './text';
import { TIMELINE_PAGE, useToneColor } from './TimelineSection';

const CARD_ROWS = 5;

/** Overview card (design E): the latest timeline rows of the last week; hidden without the plugin. */
export function RecentActivityCard() {
  const status = useAgentStatus();
  return status.data?.state === 'ok' ? <RecentActivity info={status.data.info} /> : null;
}

function RecentActivity({ info }: { info: AgentInfo }) {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const { colors } = useTheme();
  const tone = useToneColor();
  const label = useDeviceLabels();
  const timeline = useRecentTimeline({ outages: info.capabilities.includes('latency'), max: 200 });
  const rows = timeline.data
    ? buildRows(toItems(timeline.data.events, timeline.data.outages, timeline.data.foldOutages)).slice(0, CARD_ROWS)
    : null;
  const wanAddresses = useWanAddresses(
    hasWanAddresses(info) && !!timeline.data?.events.some((e) => e.type === 'wan_address'),
  );
  return (
    <Pressable accessibilityRole="button" onPress={() => nav.push(TIMELINE_PAGE)} testID="card-timeline">
      <GlassCard
        title={t('timeline:card.title')}
        icon="calendar"
        accessory={<Icon name="chevronRight" size={16} color={colors.textTertiary} />}>
        {timeline.isError ? (
          <AppText variant="subhead" tone="secondary">
            {t('timeline:card.error')}
          </AppText>
        ) : !rows ? (
          <Skeleton height={100} radius={12} />
        ) : rows.length ? (
          <View style={styles.rows}>
            {rows.map((row) => {
              const look = rowLook(row);
              const text = describeRow(t, row, lang, wanAddresses.data);
              return (
                <View key={row.key} style={styles.row} testID={`timeline-compact-${row.key}`}>
                  <Icon name={look.icon} size={15} color={tone(look.tone)} />
                  <AppText variant="subhead" numberOfLines={1} style={styles.text}>
                    {row.mac ? `${label(row.mac).name} · ${text}` : text}
                  </AppText>
                  <AppText variant="footnote" tone="secondary">
                    {rowTime(row, lang, true)}
                  </AppText>
                </View>
              );
            })}
          </View>
        ) : (
          <AppText variant="subhead" tone="secondary">
            {t('timeline:card.empty')}
          </AppText>
        )}
      </GlassCard>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  rows: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  text: { flex: 1 },
});
