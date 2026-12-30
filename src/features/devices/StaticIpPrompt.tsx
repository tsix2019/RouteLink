import { useState } from 'react';

import { ActionError } from '@/api/services/action-error';
import { staticIpChanges } from '@/api/services/client-actions';
import type { Client } from '@/api/services/clients';
import { checkStaticIp, type LedgerIssue } from '@/api/services/dhcp-ledger';
import { describeLedgerIssue } from '@/features/dhcp-ledger/text';
import { useDhcpLedger } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { PromptSheet } from '@/ui/PromptSheet';
import { RiskConfirm } from '@/ui/RiskConfirm';

/**
 * The "Static IP" prompt of a device. Before saving, the address is checked against the DHCP ledger: one that
 * another device holds, that is reserved twice or that cannot work on the LAN asks for a second confirmation.
 * When the ledger cannot be read the address is saved without the check, as before.
 */
export function StaticIpPrompt({
  visible,
  client,
  clients,
  onCancel,
  onSave,
}: {
  visible: boolean;
  client: Client;
  clients: Client[];
  onCancel(): void;
  onSave(ip: string): void;
}) {
  const t = useT();
  const ledger = useDhcpLedger(visible);
  const [conflict, setConflict] = useState<{ ip: string; issue: LedgerIssue } | null>(null);
  const nameOf = (mac: string) => clients.find((c) => c.mac === mac)?.name ?? mac;

  const submit = async (raw: string) => {
    const ip = raw.trim();
    const data = ledger.data ?? (await ledger.refetch()).data;
    const issue = data ? checkStaticIp(data, ip, client.mac) : null;
    if (issue) setConflict({ ip, issue });
    else onSave(ip);
  };

  return (
    <>
      <PromptSheet
        visible={visible && !conflict}
        title={client.isStatic ? t('devices:actions.staticIpEdit') : t('devices:actions.staticIp')}
        initialValue={client.staticIp ?? client.ipv4 ?? ''}
        placeholder="192.168.1.100"
        hint={`${t('devices:confirm.staticConsequence')} ${t('devices:confirm.applyConsequence')}`}
        confirmLabel={t('save')}
        inputProps={{
          keyboardType: 'numbers-and-punctuation',
          monospace: true,
        }}
        validate={(ip) => {
          try {
            staticIpChanges(client, ip, clients);
            return undefined;
          } catch (e) {
            return e instanceof ActionError ? describeError(t, e).title : String(e);
          }
        }}
        onCancel={onCancel}
        onSubmit={(ip) => void submit(ip)}
      />
      <RiskConfirm
        visible={visible && !!conflict}
        level="medium"
        disruptive
        title={t('devices:staticConflict.title', { ip: conflict?.ip ?? '' })}
        consequences={
          conflict ? [describeLedgerIssue(t, conflict.issue, nameOf), t('devices:staticConflict.consequence')] : []
        }
        confirmLabel={t('devices:staticConflict.confirm')}
        onCancel={() => {
          setConflict(null);
          onCancel();
        }}
        onConfirm={() => {
          const ip = conflict?.ip;
          setConflict(null);
          if (ip) onSave(ip);
        }}
      />
    </>
  );
}
