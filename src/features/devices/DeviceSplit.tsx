import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Client } from '@/api/services/clients';
import { useT } from '@/i18n';
import { EmptyState } from '@/ui/Feedback';
import { useSideInsets } from '@/ui/layout/sideInsets';
import { useWindowClass } from '@/ui/layout/windowClass';
import { useFold } from '@/ui/layout/posture';
import { useRailSpace } from '@/ui/tabs/GlassTabBar';
import { spacing } from '@/ui/theme/tokens';

import { DeviceContent, DeviceMissing } from './DeviceDetail';

/** Height of the bar Screen draws on Android (the pane sits under the same line). */
const ANDROID_BAR = 52;

/**
 * Whether the device list shows its selection beside it: on a wide window, or on a foldable held like a book
 * (or a two-screen phone), where the fold is the natural divider — list on one side, device on the other.
 */
export function useDeviceSplit(): { on: boolean; listWidth: number; gap: number } {
  const { width, cls } = useWindowClass();
  const fold = useFold();
  const rail = useRailSpace();
  if ((fold.posture === 'book' || fold.posture === 'dual') && fold.hinge) {
    // The fold's x is from the window's edge; the page starts right of the rail.
    return { on: true, listWidth: Math.max(0, fold.hinge.x - rail), gap: fold.hinge.width };
  }
  if (cls !== 'expanded') return { on: false, listWidth: 0, gap: 0 };
  const page = width - rail;
  return { on: true, listWidth: Math.round(Math.min(460, Math.max(340, page * 0.4))), gap: 0 };
}

/** The selected device beside the list, scrolling by itself. */
export function DevicePane({
  client,
  clients,
  loading,
  gap,
}: {
  client: Client | undefined;
  clients: Client[];
  loading: boolean;
  gap: number;
}) {
  const t = useT();
  const insets = useSafeAreaInsets();
  // The pane is the page's right side: a phone on its side may have its camera cutout there.
  const side = useSideInsets();
  return (
    <View
      style={[
        styles.pane,
        { marginLeft: gap, paddingRight: side.right },
        // iOS insets it under the navigation bar itself; Android draws its bar in Screen, so leave its height.
        Platform.OS === 'android' ? { paddingTop: insets.top + ANDROID_BAR } : null,
      ]}
      testID="device-pane">
      {client ? (
        <DeviceContent key={client.mac} client={client} clients={clients} />
      ) : loading ? (
        <DeviceMissing loading />
      ) : (
        <View style={styles.empty}>
          <EmptyState icon="devices" title={t('devices:split.none')} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  empty: { flex: 1, justifyContent: 'center', padding: spacing.l },
});
