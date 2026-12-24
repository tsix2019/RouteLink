import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import { useEffect } from 'react';

import { useRouters } from '@/state/routers';

/** Responses already opened: the last response stays the same until another notification is tapped. */
const opened = new Set<string>();

/**
 * Opens the screen a tapped notification points to (`data.url`), on the router it is about
 * (`data.routerId`). Covers taps that started the app and taps while it runs.
 */
export function useNotificationLinks(): void {
  const router = useRouter();
  useEffect(() => {
    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (opened.has(id)) return;
      opened.add(id);
      const data = response.notification.request.content.data ?? {};
      const { routers, activeId, setActive } = useRouters.getState();
      if (typeof data.routerId === 'string' && data.routerId !== activeId && routers.some((r) => r.id === data.routerId)) {
        setActive(data.routerId);
      }
      if (typeof data.url === 'string' && data.url.startsWith('/')) router.push(data.url as never);
    };
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last);
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, [router]);
}
