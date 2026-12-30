import { useRouter } from 'expo-router';
import { useState } from 'react';

import type { Exposure, ExposureEntry, UpnpLease } from '@/api/services/exposure';
import { useClients } from '@/hooks/router-queries';
import { useRevokeUpnp } from '@/hooks/security-audit';
import { useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { GlassButton } from '@/ui/GlassButton';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { Badge } from '@/ui/Status';
import { useToast } from '@/ui/Toast';

import { editHref, entryTarget, entryTitle, revocableLease, visibleEntries } from './exposure-view';

/** "UDP 3074". */
const portLabel = (e: ExposureEntry) => `${e.proto.toUpperCase()} ${e.extPort}`;

/**
 * The security checkup's "Open to the internet" section: every way in from the internet with where it
 * comes from and whether settings and live firewall agree. Port forwards and rules open their editor;
 * UPnP mappings can be revoked here.
 */
export function ExposureSection({ exposure }: { exposure: Exposure }) {
  const t = useT();
  const nav = useRouter();
  const toast = useToast();
  const clients = useClients();
  const revoke = useRevokeUpnp();
  const [pending, setPending] = useState<ExposureEntry | null>(null);

  const names = new Map((clients.data ?? []).flatMap((c) => (c.ipv4 ? [[c.ipv4, c.name] as const] : [])));
  const targetName = (e: ExposureEntry) => {
    const x = entryTarget(e);
    if (x.kind === 'router') return t('more:security.exposure.router');
    if (x.kind === 'zone') return t('more:security.exposure.zone', { zone: x.zone });
    return names.get(x.ip) ?? x.ip;
  };
  const { shown, builtin } = visibleEntries(exposure);
  const footer = [
    ...(exposure.kernelChecked ? [] : [t('more:security.exposure.noKernel')]),
    t('more:security.exposure.footer'),
    ...(builtin ? [t('more:security.exposure.builtinHidden', { n: builtin })] : []),
  ].join('\n');

  const run = async (lease: UpnpLease) => {
    try {
      await revoke.mutateAsync(lease);
      toast(t('more:security.exposure.revoked'));
    } catch (e) {
      toast(describeError(t, e).title, 'error');
    }
  };

  const row = (e: ExposureEntry) => {
    const href = editHref(e);
    const flagged = e.state === 'config-only' || e.state === 'kernel-only' ? e.state : null;
    return (
      <ListRow
        key={e.key}
        title={entryTitle(e, targetName(e))}
        subtitle={[t(`more:security.exposure.origin.${e.origin}`), e.name].filter(Boolean).join(' · ')}
        badges={
          flagged || e.restricted ? (
            <>
              {flagged ? <Badge label={t(`more:security.exposure.state.${flagged}`)} tone="warning" /> : null}
              {e.restricted ? <Badge label={t('more:security.exposure.restricted')} /> : null}
            </>
          ) : undefined
        }
        right={
          revocableLease(e) ? (
            <GlassButton
              compact
              label={t('more:security.exposure.revoke')}
              accessibilityLabel={t('more:security.exposure.revokeLabel', { port: portLabel(e) })}
              disabled={revoke.isPending}
              onPress={() => setPending(e)}
              testID={`exposure-revoke-${e.key}`}
            />
          ) : undefined
        }
        chevron={!!href}
        onPress={href ? () => nav.push(href) : undefined}
        testID={`exposure-${e.key}`}
      />
    );
  };

  return (
    <>
      <ListSection title={t('more:security.exposure.title')} footer={footer}>
        {shown.length ? shown.map(row) : <ListRow title={t('more:security.exposure.none')} disabled />}
      </ListSection>
      <RiskConfirm
        visible={!!pending}
        level="medium"
        disruptive
        title={
          pending
            ? t('more:security.exposure.revokeTitle', { port: portLabel(pending) })
            : ''
        }
        consequences={
          pending
            ? [
                t('more:security.exposure.revokeEffect', { device: targetName(pending) }),
                t('more:security.exposure.revokeAgain'),
              ]
            : []
        }
        confirmLabel={t('more:security.exposure.revoke')}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          const lease = pending && revocableLease(pending);
          setPending(null);
          if (lease) void run(lease);
        }}
      />
    </>
  );
}
