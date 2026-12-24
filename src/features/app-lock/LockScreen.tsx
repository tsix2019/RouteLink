import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT } from '@/i18n';
import { useSettings } from '@/state/settings';
import { AppText } from '@/ui/AppText';
import { GlassButton } from '@/ui/GlassButton';
import { Icon } from '@/ui/Icon';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

import { authenticate, deviceSecure } from './auth';
import { unlockOutcome, type UnlockOutcome } from './policy';
import { useAppLock } from './store';

type Notice = Exclude<UnlockOutcome, 'unlocked'> | null;

/**
 * Covers the whole app until the user is verified. Asks once by itself when the app is in front (never
 * during a background launch), then waits for the Unlock button.
 */
export function LockScreen() {
  const t = useT();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const asked = useRef(false);

  const unlock = useCallback(async () => {
    setBusy(true);
    const result = await authenticate({ promptMessage: t('applock:screen.prompt'), cancelLabel: t('applock:screen.cancel') });
    const outcome = unlockOutcome(result, result.success ? true : await deviceSecure());
    setBusy(false);
    if (outcome === 'unlocked') {
      setNotice(null);
      useAppLock.getState().unlock();
    } else if (outcome === 'no-security') {
      // Nothing left to verify with: never lock the user out of their own app.
      useSettings.getState().set({ appLock: false });
      setNotice(outcome);
    } else {
      setNotice(outcome);
    }
  }, [t]);

  useEffect(() => {
    const ask = () => {
      if (asked.current || AppState.currentState !== 'active') return;
      asked.current = true;
      void unlock();
    };
    ask();
    const sub = AppState.addEventListener('change', ask);
    return () => sub.remove();
  }, [unlock]);

  const noSecurity = notice === 'no-security';
  const message =
    notice === 'retry'
      ? t('applock:screen.failed')
      : notice === 'lockout'
        ? t('applock:screen.lockout')
        : noSecurity
          ? t('applock:screen.noSecurity')
          : t('applock:screen.subtitle');

  return (
    <View
      style={[styles.root, { backgroundColor: colors.background, paddingBottom: insets.bottom + spacing.xxl }]}
      testID="app-lock-screen">
      <View style={styles.center}>
        <Icon name="lock" size={48} color={colors.accent} />
        <AppText variant="title" align="center">
          {t('applock:screen.title')}
        </AppText>
        <AppText
          variant="subhead"
          tone={notice && !noSecurity ? 'warning' : 'secondary'}
          align="center"
          testID="app-lock-message">
          {message}
        </AppText>
      </View>
      <GlassButton
        label={noSecurity ? t('common:ok') : t('applock:screen.unlock')}
        variant="primary"
        icon={noSecurity ? undefined : 'lockOpen'}
        loading={busy}
        onPress={noSecurity ? () => useAppLock.getState().unlock() : () => void unlock()}
        testID="app-lock-unlock"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFill, justifyContent: 'space-between', paddingHorizontal: spacing.xl },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.m },
});
