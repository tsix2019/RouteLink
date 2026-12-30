import type { LedgerEntry, LedgerIssue } from '@/api/services/dhcp-ledger';
import type { AppT } from '@/i18n';
import { formatDuration, type Lang } from '@/utils/format';

/** One sentence for a ledger issue; `nameOf` turns a MAC into the name the app shows for it. */
export function describeLedgerIssue(t: AppT, issue: LedgerIssue, nameOf: (mac: string) => string): string {
  const ip = issue.ip;
  const name = nameOf(issue.mac);
  const other = issue.others.map((m) => t('network:ledger.quoted', { name: nameOf(m) })).join(t('network:ledger.and'));
  switch (issue.kind) {
    case 'static-taken':
      return issue.via === 'neighbor'
        ? t('network:ledger.issue.takenNeighbor', { ip, name, other })
        : t('network:ledger.issue.takenLease', { ip, name, other });
    case 'static-duplicate':
      return t('network:ledger.issue.duplicate', { ip, name, other });
    case 'static-outside':
      return t('network:ledger.issue.outside', { ip, name });
    case 'static-reserved':
      return t('network:ledger.issue.reserved', { ip, name });
    case 'static-in-pool':
      return t('network:ledger.issue.inPool', { ip, name });
  }
}

/** Where an address was seen: "Static · Lease, 2h left · Neighbour table". */
export function entrySources(t: AppT, lang: Lang, e: LedgerEntry): string {
  return e.sources
    .map((s) => {
      if (s === 'static') return t('network:ledger.source.static');
      if (s === 'neighbor') return t('network:ledger.source.neighbor');
      return typeof e.leaseSec === 'number'
        ? t('network:ledger.source.lease', { left: formatDuration(e.leaseSec, lang) })
        : t('network:ledger.source.leaseInfinite');
    })
    .join(' · ');
}
