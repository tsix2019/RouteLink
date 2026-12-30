import type { LedgerEntry, LedgerIssue } from '@/api/services/dhcp-ledger';
import { i18n, initI18n, type AppT } from '@/i18n';

import { describeLedgerIssue, entrySources } from './text';

const M1 = '02:00:00:00:00:01';
const M2 = '02:00:00:00:00:02';
const M3 = '02:00:00:00:00:03';
const names: Record<string, string> = { [M1]: 'NAS', [M2]: 'Phone', [M3]: 'TV' };
const nameOf = (mac: string) => names[mac] ?? mac;

beforeAll(() => {
  initI18n('en');
});

const en = () => i18n.getFixedT('en') as unknown as AppT;
const zh = () => i18n.getFixedT('zh-CN') as unknown as AppT;
const issue = (p: Partial<LedgerIssue>): LedgerIssue => ({
  kind: 'static-taken',
  level: 'danger',
  ip: '192.168.1.20',
  mac: M1,
  others: [M2],
  ...p,
});

describe('describeLedgerIssue', () => {
  it('names both sides of a conflict', () => {
    expect(describeLedgerIssue(en(), issue({ via: 'lease' }), nameOf)).toBe(
      '192.168.1.20 is reserved for “NAS”, but “Phone” holds it with a lease',
    );
    expect(describeLedgerIssue(en(), issue({ via: 'neighbor' }), nameOf)).toBe(
      '192.168.1.20 is reserved for “NAS”, but “Phone” is using it',
    );
    expect(describeLedgerIssue(en(), issue({ kind: 'static-duplicate', others: [M2, M3] }), nameOf)).toBe(
      '192.168.1.20 is reserved for both “NAS” and “Phone”, “TV”',
    );
    expect(describeLedgerIssue(zh(), issue({ via: 'lease' }), nameOf)).toBe(
      '192.168.1.20 已固定给「NAS」，但「Phone」正以租约占用',
    );
    expect(describeLedgerIssue(zh(), issue({ kind: 'static-duplicate', others: [M2, M3] }), nameOf)).toBe(
      '192.168.1.20 同时固定给了「NAS」和「Phone」、「TV」',
    );
  });

  it('explains addresses that cannot work and the in-range note', () => {
    expect(describeLedgerIssue(en(), issue({ kind: 'static-outside', ip: '10.9.0.20', others: [] }), nameOf)).toBe(
      '10.9.0.20, reserved for “NAS”, is not in a LAN subnet with DHCP',
    );
    expect(describeLedgerIssue(en(), issue({ kind: 'static-reserved', ip: '192.168.1.1', others: [] }), nameOf)).toBe(
      '192.168.1.1, reserved for “NAS”, is the network, broadcast or router address',
    );
    expect(
      describeLedgerIssue(
        en(),
        issue({ kind: 'static-in-pool', level: 'info', ip: '192.168.1.120', others: [] }),
        nameOf,
      ),
    ).toBe('192.168.1.120, reserved for “NAS”, is inside the dynamic range; DHCP won’t give it to anyone else');
  });
});

describe('entrySources', () => {
  const entry = (p: Partial<LedgerEntry>): LedgerEntry => ({
    ip: '192.168.1.10',
    mac: M1,
    sources: ['lease'],
    inPool: false,
    ...p,
  });

  it('lists where an address was seen, with the time left on its lease', () => {
    expect(entrySources(en(), 'en', entry({ sources: ['static', 'lease', 'neighbor'], leaseSec: 7200 }))).toBe(
      'Static · Lease, 2h left · Neighbour table',
    );
    expect(entrySources(en(), 'en', entry({ leaseSec: null }))).toBe('Lease, no expiry');
    expect(entrySources(zh(), 'zh-CN', entry({ leaseSec: 7200 }))).toBe('租约，剩 2 小时');
  });
});
