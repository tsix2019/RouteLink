import { useLocalSearchParams } from 'expo-router';

import { DeviceContent, DeviceMissing } from '@/features/devices/DeviceDetail';
import { useClients } from '@/hooks/router-queries';
import { SheetScreen } from '@/ui/SheetScreen';

/** Device sheet: everything known about one client plus its actions (large screens show it beside the list). */
export default function DeviceSheet() {
  const { mac: raw } = useLocalSearchParams<{ mac: string }>();
  const mac = decodeURIComponent(raw ?? '');
  const clients = useClients();
  const client = clients.data?.find((c) => c.mac === mac);
  return (
    <SheetScreen>
      {client ? (
        <DeviceContent client={client} clients={clients.data ?? []} />
      ) : (
        <DeviceMissing loading={clients.isLoading} />
      )}
    </SheetScreen>
  );
}
