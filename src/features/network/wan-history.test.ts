import { i18n, initI18n, type AppT } from '@/i18n';

import { isWanInterface, recordForEvent, wanAddressEventText, wanAddressText } from './wan-history';

const t = () => i18n.t as unknown as AppT;
beforeAll(() => initI18n('en'));

describe('WAN address history helpers', () => {
  it('joins the parts a record has', () => {
    expect(wanAddressText({ ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' })).toBe('203.0.113.45 · 2001:db8:45::/56');
    expect(wanAddressText({ prefix: '2001:db8:45::/56' })).toBe('2001:db8:45::/56');
    expect(wanAddressText({})).toBe('');
  });

  it('knows the WAN interfaces', () => {
    expect(isWanInterface({ name: 'wan', hasDefaultRoute: false })).toBe(true);
    expect(isWanInterface({ name: 'wan6', hasDefaultRoute: false })).toBe(true);
    expect(isWanInterface({ name: 'wwan', hasDefaultRoute: true })).toBe(true);
    expect(isWanInterface({ name: 'lan', hasDefaultRoute: false })).toBe(false);
  });
});

describe('wan_address events', () => {
  const records = [
    { ts: 5_000, reason: 'redial' as const, ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' },
    { ts: 3_000, reason: 'changed' as const, ipv4: '203.0.113.88', prefix: '2001:db8:45::/56' },
    { ts: 1_000, reason: 'initial' as const, ipv4: '198.51.100.23' },
  ];

  it('finds the record an event announced: the newest at or before it, at most ten minutes earlier', () => {
    expect(recordForEvent({ ts: 5_060, type: 'wan_address' }, records)).toBe(records[0]);
    expect(recordForEvent({ ts: 3_000, type: 'wan_address' }, records)).toBe(records[1]);
    expect(recordForEvent({ ts: 3_000 + 601, type: 'wan_address' }, records)).toBeUndefined();
    expect(recordForEvent({ ts: 1_010, type: 'wan_address' }, records)).toBeUndefined(); // initial: no event
    expect(recordForEvent({ ts: 5_060, type: 'wan_up' }, records)).toBeUndefined();
  });

  it('says what the address became, nothing when the record is not there', () => {
    expect(wanAddressEventText(t(), { ts: 5_060, type: 'wan_address' }, records)).toBe(
      'New address after reconnecting: 203.0.113.45 · 2001:db8:45::/56',
    );
    expect(wanAddressEventText(t(), { ts: 3_060, type: 'wan_address' }, records)).toBe(
      'Address changed while connected: 203.0.113.88 · 2001:db8:45::/56',
    );
    expect(wanAddressEventText(t(), { ts: 9_000, type: 'wan_address' }, [])).toBeUndefined();
  });
});
