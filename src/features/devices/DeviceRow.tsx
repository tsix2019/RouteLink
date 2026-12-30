import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { Client } from '@/api/services/clients';
import { useT } from '@/i18n';
import { Icon } from '@/ui/Icon';
import { ListRow } from '@/ui/ListSection';
import { Badge, SignalBars, StatusDot } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';

import { deviceIcon } from './deviceIcon';

export const deviceHref = (mac: string) => `/device/${encodeURIComponent(mac)}` as const;

/**
 * A client in a list; opens its sheet. In the large-screen split view `onPress` shows it in the pane beside
 * the list instead, and `selected` marks the one shown.
 */
export function DeviceRow({ client, onPress, selected }: { client: Client; onPress?: () => void; selected?: boolean }) {
  const t = useT();
  const router = useRouter();
  const { colors } = useTheme();
  const vendor = client.vendor ?? (client.randomizedMac ? t('devices:privateAddress') : undefined);
  const row = (
    <ListRow
      title={client.name}
      subtitle={[client.ipv4 ?? '—', vendor, client.ap?.name].filter(Boolean).join(' · ')}
      left={
        <View style={[styles.icon, { backgroundColor: client.online ? colors.accent : colors.separator }]}>
          <Icon name={deviceIcon(client)} size={18} color={client.online ? colors.accentText : colors.textSecondary} />
        </View>
      }
      badges={
        client.isBlocked || client.isStatic ? (
          <>
            {client.isBlocked ? <Badge label={t('devices:badge.blocked')} tone="danger" /> : null}
            {client.isStatic ? <Badge label={t('devices:badge.static')} tone="accent" /> : null}
          </>
        ) : null
      }
      right={
        <View style={styles.right}>
          {client.wifi?.signal !== undefined && client.online ? <SignalBars dbm={client.wifi.signal} /> : null}
          <StatusDot status={client.online ? 'online' : 'offline'} />
        </View>
      }
      chevron={!onPress}
      onPress={onPress ?? (() => router.push(deviceHref(client.mac)))}
      testID={`device-${client.mac}`}
    />
  );
  return selected ? (
    <View style={[styles.selected, { backgroundColor: colors.fill }]} accessibilityState={{ selected: true }}>
      {row}
    </View>
  ) : (
    row
  );
}

const styles = StyleSheet.create({
  icon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  selected: { borderRadius: 12 },
});
