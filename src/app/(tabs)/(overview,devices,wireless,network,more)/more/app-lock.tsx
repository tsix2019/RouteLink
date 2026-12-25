import { useState } from 'react';
import { Platform } from 'react-native';

import { authenticate, deviceSecure, enableBlocker } from '@/features/app-lock/auth';
import { APP_LOCK_DELAY_KEY, APP_LOCK_DELAYS, unlockOutcome } from '@/features/app-lock/policy';
import { useT } from '@/i18n';
import { useSettings } from '@/state/settings';
import { Icon } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { useToast } from '@/ui/Toast';

/** App lock settings: off by default; turning it on (or off) needs one successful check first. */
export default function AppLockSettings() {
  const t = useT();
  const toast = useToast();
  const { colors } = useTheme();
  const enabled = useSettings((s) => s.appLock);
  const delay = useSettings((s) => s.appLockDelayMin);
  const set = useSettings((s) => s.set);
  const [busy, setBusy] = useState(false);

  const toggle = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (on) {
        const blocker = await enableBlocker();
        if (blocker) {
          toast(t(blocker === 'no-hardware' ? 'applock:enable.noHardware' : 'applock:enable.notEnrolled'), 'warning');
          return;
        }
      }
      const result = await authenticate({
        promptMessage: t(on ? 'applock:enable.prompt' : 'applock:disable.prompt'),
        cancelLabel: t('applock:screen.cancel'),
      });
      const outcome = unlockOutcome(result, result.success ? true : await deviceSecure());
      // Turning off on a device without a screen lock any more: nothing can verify, so allow it.
      if (outcome === 'unlocked' || (!on && outcome === 'no-security')) set({ appLock: on });
      else toast(t(on ? 'applock:enable.failed' : 'applock:disable.failed'), 'warning');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={t('applock:title')}>
      <ListSection
        footer={t(Platform.OS === 'android' ? 'applock:settings.footerAndroid' : 'applock:settings.footer')}>
        <ListRow
          title={t('applock:settings.toggle')}
          icon="lock"
          switchValue={enabled}
          disabled={busy}
          onSwitch={(v) => void toggle(v)}
          testID="applock-toggle"
        />
      </ListSection>
      {enabled ? (
        <ListSection title={t('applock:settings.delay')} footer={t('applock:settings.delayFooter')}>
          {APP_LOCK_DELAYS.map((d) => (
            <ListRow
              key={d}
              title={t(`applock:settings.delays.${APP_LOCK_DELAY_KEY[d]}`)}
              right={d === delay ? <Icon name="check" size={18} color={colors.accent} /> : undefined}
              onPress={() => set({ appLockDelayMin: d })}
              detail={false}
              testID={`applock-delay-${d}`}
            />
          ))}
        </ListSection>
      ) : null}
    </Screen>
  );
}
