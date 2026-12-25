import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Platform } from 'react-native';

import { useT, type LanguagePreference } from '@/i18n';
import { useNetworkCheckSettings } from '@/state/network-check';
import { useRouters } from '@/state/routers';
import { useSettings, type RefreshInterval, type ThemePreference } from '@/state/settings';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { SelectSheet } from '@/ui/SelectSheet';
import { Columns } from '@/ui/layout/Columns';

type Picker = 'language' | 'theme' | 'refresh' | null;

const LANGUAGES: LanguagePreference[] = ['system', 'zh-CN', 'en'];
const THEMES: ThemePreference[] = ['system', 'light', 'dark'];
const INTERVALS: RefreshInterval[] = [1, 2, 5, 10];

/** App Settings: the app's own preferences, grouped, one page off the More tab. */
export default function AppSettings() {
  const t = useT();
  const nav = useRouter();
  const settings = useSettings();
  const routerCount = useRouters((s) => s.routers.length);
  const networkCheck = useNetworkCheckSettings((s) => s.mode);
  const setNetworkCheck = useNetworkCheckSettings((s) => s.setMode);
  const [picker, setPicker] = useState<Picker>(null);
  const open = (path: string) => nav.push(path as Href);
  const android = Platform.OS === 'android';

  return (
    <>
      <Screen wide title={t('settings:app')}>
        <Columns>
          <ListSection title={t('settings:groups.general')}>
            <ListRow
              title={t('settings:language.title')}
              icon="language"
              value={t(`settings:language.${settings.language}`)}
              chevron
              onPress={() => setPicker('language')}
              testID="more-language"
            />
            <ListRow
              title={t('settings:theme.title')}
              icon="appearance"
              value={t(`settings:theme.${settings.theme}`)}
              chevron
              onPress={() => setPicker('theme')}
              testID="more-theme"
            />
            <ListRow
              title={t('settings:refresh.title')}
              icon="timer"
              value={t('settings:refresh.value', { count: settings.refreshIntervalSec })}
              chevron
              onPress={() => setPicker('refresh')}
              testID="more-refresh"
            />
            {android ? (
              <ListRow
                title={t('settings:reduceTransparency.title')}
                icon="transparency"
                switchValue={settings.reduceTransparency}
                onSwitch={(v) => settings.set({ reduceTransparency: v })}
              />
            ) : null}
          </ListSection>

          <ListSection title={t(android ? 'settings:groups.notifyWidgets' : 'settings:groups.notify')}>
            <ListRow
              title={t('settings:notify.title')}
              icon="bell"
              chevron
              onPress={() => open('/more/notifications')}
              testID="more-notifications"
            />
            {android ? (
              <ListRow
                title={t('settings:widgets.title')}
                icon="widget"
                chevron
                onPress={() => open('/more/widgets')}
                testID="more-widgets"
              />
            ) : null}
          </ListSection>

          <ListSection title={t('settings:groups.privacy')}>
            <ListRow
              title={t('applock:title')}
              icon="lock"
              value={t(settings.appLock ? 'applock:on' : 'applock:off')}
              chevron
              onPress={() => open('/more/app-lock')}
              testID="more-app-lock"
            />
            <ListRow
              title={t('assistant:settings')}
              icon="assistant"
              chevron
              onPress={() => open('/more/assistant')}
              testID="more-assistant-settings"
            />
          </ListSection>

          <ListSection title={t('settings:groups.advanced')} footer={t('netcheck:settings.hint')}>
            <ListRow
              title={t('netcheck:settings.title')}
              icon="speed"
              switchValue={networkCheck === 'on'}
              onSwitch={(v) => setNetworkCheck(v ? 'on' : 'off')}
              testID="more-network-check"
            />
            <ListRow
              title={t('settings:demo.title')}
              icon="demo"
              switchValue={settings.demoMode}
              onSwitch={(v) => {
                settings.set({ demoMode: v });
                if (!v && routerCount === 0) nav.replace('/welcome');
              }}
              testID="more-demo"
            />
          </ListSection>
        </Columns>
      </Screen>

      <SelectSheet
        visible={picker === 'language'}
        title={t('settings:language.title')}
        options={LANGUAGES.map((v) => ({ value: v, label: t(`settings:language.${v}`) }))}
        value={settings.language}
        onSelect={(v) => {
          settings.set({ language: v });
          setPicker(null);
        }}
        onCancel={() => setPicker(null)}
      />
      <SelectSheet
        visible={picker === 'theme'}
        title={t('settings:theme.title')}
        options={THEMES.map((v) => ({ value: v, label: t(`settings:theme.${v}`) }))}
        value={settings.theme}
        onSelect={(v) => {
          settings.set({ theme: v });
          setPicker(null);
        }}
        onCancel={() => setPicker(null)}
      />
      <SelectSheet
        visible={picker === 'refresh'}
        title={t('settings:refresh.title')}
        options={INTERVALS.map((v) => ({ value: String(v), label: t('settings:refresh.value', { count: v }) }))}
        value={String(settings.refreshIntervalSec)}
        onSelect={(v) => {
          settings.set({ refreshIntervalSec: Number(v) as RefreshInterval });
          setPicker(null);
        }}
        onCancel={() => setPicker(null)}
      />
    </>
  );
}
