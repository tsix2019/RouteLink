import { useRouter, type Href } from 'expo-router';

import { getLeds } from '@/api/services/leds';
import { useRouterQuery } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';

/** Services & Software: what runs on the router and what is installed on it, one page off the More tab. */
export default function Software() {
  const t = useT();
  const nav = useRouter();
  // Most x86 routers have no LEDs: the row only shows when there is something to set.
  const hasLeds = !!useRouterQuery(['leds'], getLeds).data?.length;
  const open = (path: string) => nav.push(path as Href);
  return (
    <Screen title={t('more:software')}>
      <ListSection title={t('more:softwareRunning')}>
        <ListRow
          title={t('more:services')}
          icon="services"
          chevron
          onPress={() => open('/more/services')}
          testID="more-services"
        />
        <ListRow
          title={t('more:processes')}
          icon="process"
          chevron
          onPress={() => open('/more/processes')}
          testID="more-processes"
        />
        <ListRow title={t('more:cron')} icon="schedule" chevron onPress={() => open('/more/cron')} testID="more-cron" />
      </ListSection>
      <ListSection title={t('more:softwareInstalled')}>
        <ListRow
          title={t('more:packages')}
          icon="package"
          chevron
          onPress={() => open('/more/packages')}
          testID="more-packages"
        />
        <ListRow
          title={t('storage:entry')}
          icon="storage"
          chevron
          onPress={() => open('/more/storage')}
          testID="more-storage"
        />
        {hasLeds ? (
          <ListRow title={t('more:leds')} icon="light" chevron onPress={() => open('/more/leds')} testID="more-leds" />
        ) : null}
      </ListSection>
    </Screen>
  );
}
