import { useOpenPage } from '@/features/navigation/tabs';
import { useAgentStatus, useRecentTimeline } from '@/hooks/agent-queries';
import { useT } from '@/i18n';
import { ListRow } from '@/ui/ListSection';

import { buildRows, toItems } from './model';
import { TIMELINE_PAGE, TimelineSection } from './TimelineSection';

const DEVICE_ROWS = 3;

/** Device sheet (design E): this device's latest timeline rows and a link to its full timeline. */
export function DeviceTimelineSection({ mac }: { mac: string }) {
  const status = useAgentStatus();
  return status.data?.state === 'ok' ? <DeviceTimeline mac={mac} /> : null;
}

function DeviceTimeline({ mac }: { mac: string }) {
  const t = useT();
  const openPage = useOpenPage();
  const timeline = useRecentTimeline({ mac, max: 200 });
  // Unknown to the plugin or unreadable: no section rather than "Loading…" for good.
  if (timeline.isError) return null;
  const rows = timeline.data ? buildRows(toItems(timeline.data.events)).slice(0, DEVICE_ROWS) : [];
  return (
    <TimelineSection
      title={t('timeline:device.title')}
      rows={rows}
      withDay
      names={false}
      empty={timeline.data ? t('timeline:device.empty') : t('loading')}>
      {/* From the sheet this closes it and pushes the page onto the tab underneath (useOpenPage). */}
      <ListRow
        key="all"
        icon="calendar"
        title={t('timeline:device.all')}
        chevron
        onPress={() => openPage(`${TIMELINE_PAGE}?mac=${encodeURIComponent(mac)}`)}
        testID="device-timeline"
      />
    </TimelineSection>
  );
}
