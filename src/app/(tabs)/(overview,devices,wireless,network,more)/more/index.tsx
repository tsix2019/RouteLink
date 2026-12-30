import { Stack, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Platform } from 'react-native';

import { isAvailable } from '@/api/capabilities';
import { useFactoryReset } from '@/features/maintenance/useFactoryReset';
import { searchDestinations } from '@/features/navigation/catalog';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { RouterSwitcherCapsule } from '@/features/routers/RouterSwitcherCapsule';
import { useRebootConfirm } from '@/features/routers/useRebootConfirm';
import { hasUpdate } from '@/features/update/check';
import { useAgentStatus } from '@/hooks/agent-queries';
import { useCapabilities } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { useRouters } from '@/state/routers';
import { useSettings } from '@/state/settings';
import { EmptyState } from '@/ui/Feedback';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { Badge } from '@/ui/Status';
import { TextField } from '@/ui/TextField';
import { Columns } from '@/ui/layout/Columns';

/**
 * More tab, like iOS Settings: a search over every page in the app, then four short groups. The router's
 * software (services, processes, packages, tasks, storage, LEDs) and the app's own preferences each live
 * on a page of their own, so the list here stays short.
 */
export default function More() {
  const t = useT();
  const nav = useRouter();
  const { router } = useActiveRouter();
  const routerCount = useRouters((s) => s.routers.length);
  const updateLatest = useSettings((s) => s.updateLatest);
  const reboot = useRebootConfirm();
  const reset = useFactoryReset();
  const caps = useCapabilities();
  // The timeline only exists with the plugin: without it the row is left out (design E).
  const agentOk = useAgentStatus().data?.state === 'ok';
  const [query, setQuery] = useState('');
  const hasRouter = !!router;
  const results = searchDestinations(query, { hasRouter });
  const open = (path: string) => nav.push(path as Href);

  return (
    <>
      {Platform.OS === 'ios' ? (
        <Stack.Screen
          options={{
            headerSearchBarOptions: {
              placeholder: t('more:search'),
              onChangeText: (e) => setQuery(e.nativeEvent.text),
              onCancelButtonPress: () => setQuery(''),
              hideWhenScrolling: false,
            },
          }}
        />
      ) : null}
      <Screen wide title={t('tabs.more')} headerLeft={<RouterSwitcherCapsule />}>
        {Platform.OS === 'android' ? (
          <TextField
            placeholder={t('more:search')}
            value={query}
            onChangeText={setQuery}
            clearButtonMode="while-editing"
            testID="more-search"
          />
        ) : null}

        {query.trim() ? (
          results.length ? (
            <ListSection title={t('more:searchResults')}>
              {results.map((d) => (
                <ListRow
                  key={`${d.path}-${d.title}`}
                  title={t(d.title as never)}
                  subtitle={t(d.section as never)}
                  icon={d.icon}
                  chevron
                  onPress={() => open(d.path)}
                  testID={`more-result-${d.path}`}
                />
              ))}
            </ListSection>
          ) : (
            <EmptyState icon="search" title={t('more:searchEmpty', { query: query.trim() })} />
          )
        ) : (
          <Columns>
            <ListSection title={t('more:router')}>
              <ListRow
                title={t('more:system')}
                icon="settings"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/system')}
                testID="more-system"
              />
              <ListRow
                title={t('more:software')}
                subtitle={t('more:softwareHint')}
                icon="package"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/software')}
                testID="more-software"
              />
              <ListRow
                title={t('more:security.title')}
                icon="shield"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/security')}
                testID="more-security"
              />
              <ListRow
                title={t('more:logs')}
                icon="logs"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/logs')}
                testID="more-logs"
              />
              {agentOk ? (
                <ListRow
                  title={t('timeline:title')}
                  icon="calendar"
                  chevron
                  disabled={!hasRouter}
                  onPress={() => open('/more/timeline')}
                  testID="more-timeline"
                />
              ) : null}
              <ListRow
                title={t('agent:title')}
                icon="plugin"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/agent')}
                testID="more-agent"
              />
            </ListSection>

            <ListSection title={t('more:tools')}>
              <ListRow
                title={t('assistant:title')}
                icon="assistant"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/assistant')}
                testID="more-assistant"
              />
              <ListRow
                title={t('terminal:entry')}
                icon="terminal"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/terminal')}
                testID="more-terminal"
              />
              <ListRow
                title={t('more:wol')}
                icon="bolt"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/wol')}
                testID="more-wol"
              />
            </ListSection>

            <ListSection title={t('more:maintenance')}>
              <ListRow
                title={t('more:backup')}
                icon="backup"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/backup')}
                testID="more-backup"
              />
              <ListRow
                title={t('more:firmware')}
                icon="firmware"
                chevron
                disabled={!hasRouter}
                onPress={() => open('/more/firmware')}
                testID="more-firmware"
              />
              <ListRow
                title={t('more:reboot')}
                icon="power"
                destructive
                disabled={!hasRouter}
                onPress={reboot.open}
                testID="more-reboot"
              />
              <ListRow
                title={t('more:reset')}
                icon="reset"
                destructive
                disabled={!hasRouter || !isAvailable(caps.data, 'system.reset')}
                onPress={reset.open}
                testID="more-reset"
              />
            </ListSection>

            <ListSection title={t('more:app')}>
              <ListRow
                title={t('more:manageRouters')}
                icon="router"
                value={routerCount ? String(routerCount) : undefined}
                chevron
                onPress={() => open('/more/routers')}
                testID="more-routers"
              />
              <ListRow
                title={t('settings:app')}
                subtitle={t('settings:appHint')}
                icon="appearance"
                chevron
                onPress={() => open('/more/settings')}
                testID="more-settings"
              />
              <ListRow
                title={t('more:about')}
                icon="about"
                right={
                  hasUpdate(updateLatest) ? <Badge label={t('more:updateScreen.badge')} tone="accent" /> : undefined
                }
                chevron
                onPress={() => open('/more/about')}
                testID="more-about"
              />
            </ListSection>
          </Columns>
        )}
      </Screen>
      {reboot.element}
      {reset.element}
    </>
  );
}
