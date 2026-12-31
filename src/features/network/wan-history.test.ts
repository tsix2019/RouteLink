import { isWanInterface, wanAddressText } from './wan-history';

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
