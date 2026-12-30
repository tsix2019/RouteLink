import type { Exposure, ExposureEntry } from '@/api/services/exposure';

import { editHref, entryTarget, entryTitle, revocableLease, visibleEntries } from './exposure-view';

const entry = (e: Partial<ExposureEntry>): ExposureEntry => ({
  key: 'k',
  kind: 'forward',
  proto: 'tcp',
  extPort: '8443',
  target: '192.0.2.20',
  intPort: '443',
  restricted: false,
  state: 'consistent',
  origin: 'firewall',
  builtin: false,
  section: 'f1',
  ...e,
});

describe('exposure view', () => {
  it('tells the router, a zone and a host apart', () => {
    expect(entryTarget(entry({ target: 'router' }))).toEqual({ kind: 'router' });
    expect(entryTarget(entry({ target: 'zone:lan' }))).toEqual({ kind: 'zone', zone: 'lan' });
    expect(entryTarget(entry({}))).toEqual({ kind: 'host', ip: '192.0.2.20' });
  });

  it('writes the inside port only where it differs', () => {
    expect(entryTitle(entry({}), 'NAS')).toBe('TCP 8443 → NAS:443');
    expect(entryTitle(entry({ intPort: '8443' }), 'NAS')).toBe('TCP 8443 → NAS');
  });

  it('keeps OpenWrt’s default rules out of the list, as a count', () => {
    const x: Exposure = { entries: [entry({}), entry({ key: 'b', builtin: true })], kernelChecked: true, upnpEnabled: false };
    expect(visibleEntries(x)).toEqual({ shown: [x.entries[0]], builtin: 1 });
  });

  it('links port forwards and rules from the settings to their editors', () => {
    expect(editHref(entry({}))).toBe('/network/edit/forward?section=f1');
    expect(editHref(entry({ kind: 'rule', section: 'cfg 1' }))).toBe('/network/edit/rule?section=cfg%201');
    expect(editHref(entry({ kind: 'upnp', origin: 'upnp', section: undefined }))).toBeNull();
    expect(editHref(entry({ origin: 'other', state: 'kernel-only', section: undefined }))).toBeNull();
  });

  it('offers revoke only for a UPnP lease the router can match to its lease line', () => {
    const lease = (revocable: boolean) => ({
      ref: { via: 'luci' as const, token: 1, revocable },
      proto: 'udp' as const,
      extPort: 3074,
      ip: '192.0.2.30',
      intPort: 3074,
      description: '',
    });
    const upnp = { kind: 'upnp' as const, origin: 'upnp' as const, section: undefined };
    expect(revocableLease(entry({ ...upnp, lease: lease(true) }))).toEqual(lease(true));
    expect(revocableLease(entry({ ...upnp, lease: lease(false) }))).toBeNull();
    expect(revocableLease(entry(upnp))).toBeNull();
  });
});
