import { useRouter } from 'expo-router';
import { useState } from 'react';

import { allowNotifications } from '@/features/background/task';
import { useT } from '@/i18n';
import { ListRow, ListSection } from '@/ui/ListSection';
import { SelectSheet } from '@/ui/SelectSheet';
import { useToast } from '@/ui/Toast';

import { LEAVE_AFTER_CHOICES, type PresenceAlert } from './presence';
import { usePresenceAlert } from './usePresenceAlert';

/** Device sheet: a notice when this device comes home and / or leaves ("Xiaoming's phone is home"). */
export function PresenceAlertSection({ mac, name }: { mac: string; name: string }) {
  const t = useT();
  const nav = useRouter();
  const toast = useToast();
  const alert = usePresenceAlert(mac);
  const [picking, setPicking] = useState(false);
  const { value, mode } = alert;
  const blocked = mode === 'app' && !alert.canRunInBackground;

  const update = async (next: PresenceAlert) => {
    // The app shows these itself only without the plugin; the router's channels need no permission here.
    if (mode === 'app' && (next.arrive || next.leave) && !(await allowNotifications())) {
      toast(t('settings:notify.permissionDenied'), 'warning');
      return;
    }
    await alert.set(next).catch(() => toast(t('devices:presence.failed'), 'error'));
  };

  const footer =
    mode === 'router'
      ? t('devices:presence.footerRouter', { channels: alert.channels.join(', ') || '—' })
      : mode === 'no-channel'
        ? t('devices:presence.footerNoChannel')
        : blocked
          ? t('devices:presence.footerNeedsPassword')
          : t('devices:presence.footerApp');

  if (!alert.ready) return null;
  return (
    <>
      <ListSection title={t('devices:presence.title')} footer={footer}>
        <ListRow
          icon="bell"
          title={t('devices:presence.arrive')}
          subtitle={t('devices:presence.arriveHint', { name })}
          switchValue={value.arrive}
          disabled={alert.busy || blocked}
          onSwitch={(v) => void update({ ...value, arrive: v })}
          testID="presence-arrive"
        />
        <ListRow
          icon="bell"
          title={t('devices:presence.leave')}
          subtitle={t('devices:presence.leaveHint', { name })}
          switchValue={value.leave}
          disabled={alert.busy || blocked}
          onSwitch={(v) => void update({ ...value, leave: v })}
          testID="presence-leave"
        />
        {value.leave ? (
          <ListRow
            icon="timer"
            title={t('devices:presence.leaveAfter')}
            value={t('devices:presence.minutes', { count: value.leaveAfter })}
            chevron
            disabled={alert.busy}
            onPress={() => setPicking(true)}
            testID="presence-leave-after"
          />
        ) : null}
        {mode === 'no-channel' ? (
          <ListRow
            icon="settings"
            title={t('devices:presence.setUpPush')}
            chevron
            onPress={() => nav.dismissTo('/more/agent/notify', { withAnchor: true })}
            testID="presence-setup"
          />
        ) : null}
      </ListSection>
      <SelectSheet
        visible={picking}
        title={t('devices:presence.leaveAfter')}
        options={LEAVE_AFTER_CHOICES.map((m) => ({
          value: String(m),
          label: t('devices:presence.minutes', { count: m }),
        }))}
        value={String(value.leaveAfter)}
        onSelect={(v) => {
          setPicking(false);
          void update({ ...value, leaveAfter: Number(v) });
        }}
        onCancel={() => setPicking(false)}
      />
    </>
  );
}
