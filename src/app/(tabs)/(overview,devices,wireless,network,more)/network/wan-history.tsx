import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { AgentInfo } from '@/api/services/agent';
import { hasWanAddresses } from '@/api/services/agent-diag';
import { AGENT_PAGE, AgentGate } from '@/features/agent/AgentGate';
import { WAN_HISTORY_DAYS, useInvalidateAgent, useWanAddresses } from '@/hooks/agent-queries';
import { useLang, useT } from '@/i18n';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { spacing } from '@/ui/theme/tokens';
import { formatDayTime } from '@/utils/dates';

/** The WAN's public addresses over the last year, as the router plugin recorded them (homelab plan F). */
export default function WanHistory() {
  const t = useT();
  const refresh = useInvalidateAgent();
  return (
    <Screen title={t('network:wanHistory.title')} onRefresh={refresh}>
      <AgentGate>{(info) => <WanHistoryContent info={info} />}</AgentGate>
    </Screen>
  );
}

function WanHistoryContent({ info }: { info: AgentInfo }) {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const capable = hasWanAddresses(info);
  const records = useWanAddresses(capable);

  if (!capable) {
    return (
      <EmptyState
        icon="plugin"
        title={t('network:wanHistory.tooOld.title')}
        message={t('network:wanHistory.tooOld.message')}
        action={{ label: t('network:wanHistory.tooOld.action'), onPress: () => nav.push(AGENT_PAGE) }}
      />
    );
  }
  if (records.isError) return <ErrorState error={records.error} onRetry={() => void records.refetch()} />;
  if (!records.data) {
    return (
      <View style={styles.loading}>
        <Skeleton height={44} radius={10} />
        <Skeleton height={44} radius={10} />
      </View>
    );
  }
  return (
    <ListSection
      title={t('network:wanHistory.listTitle')}
      footer={t('network:wanHistory.footer', { days: WAN_HISTORY_DAYS })}>
      {records.data.length ? (
        records.data.map((r) => (
          <ListRow
            key={`${r.ts}-${r.ipv4 ?? ''}-${r.prefix ?? ''}`}
            icon="globe"
            title={r.ipv4 ?? t('network:wanHistory.noIpv4')}
            subtitle={[t(`network:wanHistory.reason.${r.reason}`), r.prefix].filter(Boolean).join(' · ')}
            value={formatDayTime(r.ts, lang, { year: true })}
            testID={`wan-history-${r.ts}`}
          />
        ))
      ) : (
        <ListRow title={t('network:wanHistory.empty')} icon="check" />
      )}
    </ListSection>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
});
