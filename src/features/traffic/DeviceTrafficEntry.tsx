
import { AGENT_PAGE } from '@/features/agent/AgentGate';
import { useOpenPage } from '@/features/navigation/tabs';
import { useAgentDevices, useAgentStatus } from '@/hooks/agent-queries';
import { useT } from '@/i18n';
import { ListRow, ListSection } from '@/ui/ListSection';
import { formatBytes } from '@/utils/format';

/**
 * "Traffic" row in the device sheet: today's usage, opening the device's traffic page on the tab under
 * the sheet (useOpenPage closes the sheet on the way).
 */
export function DeviceTrafficEntry({ mac }: { mac: string }) {
  const t = useT();
  const openPage = useOpenPage();
  const status = useAgentStatus();
  const ok = status.data?.state === 'ok';
  const device = useAgentDevices(ok).data?.find((d) => d.mac === mac);
  if (!status.data) return null;
  return (
    <ListSection>
      {ok ? (
        <ListRow
          icon="chart"
          title={t('traffic:device.row')}
          subtitle={
            device
              ? t('traffic:device.today', { rx: formatBytes(device.today.rx), tx: formatBytes(device.today.tx) })
              : undefined
          }
          chevron
          onPress={() => openPage(`/network/traffic/${encodeURIComponent(mac)}`)}
          testID="device-traffic"
        />
      ) : (
        <ListRow
          icon="chart"
          title={t('traffic:device.row')}
          subtitle={t('traffic:device.needsPlugin')}
          chevron
          onPress={() => openPage(AGENT_PAGE)}
          testID="device-traffic"
        />
      )}
    </ListSection>
  );
}
