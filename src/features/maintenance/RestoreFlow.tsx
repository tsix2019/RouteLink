import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';

import { backupContents, uploadBackup } from '@/api/services/backup';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useT } from '@/i18n';
import { BusyOverlay } from '@/ui/BusyOverlay';
import { describeError } from '@/ui/errorText';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { useToast } from '@/ui/Toast';

import { BackupFirst } from './BackupFirst';

export type RestoreSource = { name: string; read(): Promise<Uint8Array> };

/**
 * MO-9's restore: offer a backup of the current settings, upload and check the archive (the confirmation lists
 * what it holds), then the high-risk confirmation and the progress screen. Shared by the backup screen and the
 * backup history.
 */
export function useRestoreFlow(onBackedUp?: () => void): { start(source: RestoreSource): void; element: ReactNode } {
  const t = useT();
  const toast = useToast();
  const nav = useRouter();
  const { connection, router } = useActiveRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [source, setSource] = useState<RestoreSource | null>(null);
  const [checked, setChecked] = useState<{ name: string; contents: string[] } | null>(null);

  const prepare = async (s: RestoreSource) => {
    if (!connection) return;
    try {
      const bytes = await s.read();
      setBusy(t('more:backupScreen.uploading', { progress: '0%' }));
      await uploadBackup(connection, bytes, (sent) =>
        setBusy(t('more:backupScreen.uploading', { progress: `${Math.round((sent / bytes.length) * 100)}%` })),
      );
      setBusy(t('more:backupScreen.checking'));
      setChecked({ name: s.name, contents: await backupContents(connection) });
    } catch (e) {
      toast(describeError(t, e).title, 'error');
    } finally {
      setBusy(null);
    }
  };

  const configs = checked?.contents.filter((f) => f.startsWith('etc/config/')).map((f) => f.slice(11)) ?? [];
  const element = (
    <>
      <BackupFirst
        visible={!!source}
        onCancel={() => setSource(null)}
        onContinue={() => {
          const s = source!;
          setSource(null);
          onBackedUp?.();
          void prepare(s);
        }}
      />
      <RiskConfirm
        visible={!!checked}
        level="high"
        title={t('more:backupScreen.restoreTitle')}
        subtitle={checked?.name}
        consequences={[
          t('more:backupScreen.restoreRisks.replace'),
          t('more:backupScreen.restoreRisks.reboot'),
          t('more:backupScreen.restoreRisks.address'),
          t('more:backupScreen.restoreRisks.power'),
          t('more:backupScreen.contents', {
            count: checked?.contents.length ?? 0,
            files: configs.slice(0, 6).join(', ') + (configs.length > 6 ? '…' : ''),
          }),
        ]}
        confirmPhrase={router?.name}
        confirmLabel={t('more:backupScreen.confirm')}
        onConfirm={() => {
          setChecked(null);
          nav.push('/maintenance?mode=restore');
        }}
        onCancel={() => setChecked(null)}
      />
      <BusyOverlay visible={!!busy} title={busy ?? ''} />
    </>
  );
  return { start: setSource, element };
}
