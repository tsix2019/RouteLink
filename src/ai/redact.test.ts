import {
  DEFAULT_PRIVACY,
  ipOut,
  isIpv6,
  isPrivateIp,
  macOut,
  maskIp,
  maskMac,
  nameOut,
  scrubText,
  stripSecrets,
  type Privacy,
} from './redact';

const off = (patch: Partial<Privacy>): Privacy => ({ ...DEFAULT_PRIVACY, ...patch });

describe('masking', () => {
  it('keeps the manufacturer half of a MAC and the network half of a public address', () => {
    expect(maskMac('3c:22:fb:61:0e:8d')).toBe('3C:22:FB:**:**:**');
    expect(maskIp('203.0.113.45')).toBe('203.0.*.*');
    expect(maskIp('2001:db8:1234:5678::1')).toBe('2001:db8:1234::*');
    expect(maskIp('192.168.8.101')).toBe('192.168.8.101');
  });

  it('keeps three groups of an IPv6 address even when "::" is among them', () => {
    expect(maskIp('2001:db8::1')).toBe('2001:db8:0::*');
    expect(maskIp('2001:0db8:0001:ff00::')).toBe('2001:db8:1::*');
  });

  it('tells IPv6 addresses from clock times and MAC addresses', () => {
    for (const s of ['2001:db8::1', '::1', 'fe80::1', '2001:db8:1:2:3:4:5:6']) expect(isIpv6(s)).toBe(true);
    for (const s of ['12:34:56', 'f2:4c:1d:7e:3a:91', 'F2:4C:1D:', '1:2:3:4:5:6:7:8:9', '1::2::3']) {
      expect(isIpv6(s)).toBe(false);
    }
  });

  it('knows private, CGNAT, link-local and ULA addresses', () => {
    for (const ip of ['10.1.2.3', '172.20.0.1', '192.168.1.1', '100.64.0.9', '169.254.1.1', 'fd00::1', 'fe80::1']) {
      expect(isPrivateIp(ip)).toBe(true);
    }
    for (const ip of ['203.0.113.45', '8.8.8.8', '172.32.0.1', '2001:db8::1']) expect(isPrivateIp(ip)).toBe(false);
  });
});

describe('what goes out', () => {
  it('masks by default, sends in full when masking is off, nothing when a kind is off', () => {
    expect(macOut('3c:22:fb:61:0e:8d', DEFAULT_PRIVACY)).toBe('3C:22:FB:**:**:**');
    expect(macOut('3c:22:fb:61:0e:8d', off({ mask: false }))).toBe('3C:22:FB:61:0E:8D');
    expect(macOut('3c:22:fb:61:0e:8d', off({ macs: false }))).toBeUndefined();
    expect(ipOut('203.0.113.45', DEFAULT_PRIVACY)).toBe('203.0.*.*');
    expect(ipOut('192.168.8.5', DEFAULT_PRIVACY)).toBe('192.168.8.5');
    expect(ipOut('192.168.8.5', off({ ips: false }))).toBeUndefined();
    expect(nameOut('Alice-iPhone', off({ names: false }))).toBeUndefined();
  });

  it('scrubs log lines the same way', () => {
    const line = 'DHCPACK(br-lan) 192.168.8.105 f2:4c:1d:7e:3a:91 Galaxy-S25 via 203.0.113.45';
    expect(scrubText(line, DEFAULT_PRIVACY)).toBe(
      'DHCPACK(br-lan) 192.168.8.105 F2:4C:1D:**:**:** Galaxy-S25 via 203.0.*.*',
    );
    expect(scrubText(line, off({ ips: false, macs: false }))).toBe('DHCPACK(br-lan) [ip] [mac] Galaxy-S25 via [ip]');
    expect(scrubText('version 1.2.300.4', DEFAULT_PRIVACY)).toBe('version 1.2.300.4');
  });

  it('scrubs IPv6 addresses and the WAN prefix in log lines (plan F)', () => {
    const line =
      'odhcp6c[1234]: got prefix 2001:db8:1:ff00::/56 on pppoe-wan, address 2001:db8:abcd::1, router fe80::1 at 12:34:56';
    expect(scrubText(line, DEFAULT_PRIVACY)).toBe(
      'odhcp6c[1234]: got prefix 2001:db8:1::* on pppoe-wan, address 2001:db8:abcd::*, router fe80::1 at 12:34:56',
    );
    expect(scrubText(line, off({ mask: false }))).toBe(line);
    expect(scrubText(line, off({ ips: false }))).toBe(
      'odhcp6c[1234]: got prefix [ip] on pppoe-wan, address [ip], router [ip] at 12:34:56',
    );
    // MACs are handled first and stay as they were
    expect(scrubText('f2:4c:1d:7e:3a:91 at 2001:db8::5.', DEFAULT_PRIVACY)).toBe('F2:4C:1D:**:**:** at 2001:db8:0::*.');
  });

  it('leaves non-addresses and decorated addresses sane', () => {
    expect(scrubText('at 12:34:56 mac aa:bb:cc:dd:ee:ff :: ok', DEFAULT_PRIVACY)).toBe(
      'at 12:34:56 mac AA:BB:CC:**:**:** :: ok',
    );
    expect(scrubText('[2001:db8::1]:443 and 2001:db8::2%eth0', DEFAULT_PRIVACY)).toBe(
      '[2001:db8:0::*]:443 and 2001:db8:0::*%eth0',
    );
  });

  it('treats an EUI-64 interface identifier as a MAC in any IPv6 address', () => {
    const ula = 'inet6 fd12:3456:789a::f24c:1dff:fe7e:3a91 up';
    const glob = 'inet6 2001:db8:1:2:f24c:1dff:fe7e:3a91 up';
    // ULA is private: sent as it is, unless MAC hiding hides its MAC half
    expect(scrubText(ula, DEFAULT_PRIVACY)).toBe('inet6 fd12:3456:789a::* up');
    expect(scrubText(ula, off({ mask: false }))).toBe(ula);
    expect(scrubText(ula, off({ macs: false }))).toBe('inet6 [mac] up');
    expect(scrubText(ula, off({ ips: false }))).toBe('inet6 [ip] up');
    // global: masked as before by default (the identifier is cut off), the MAC rule applies to the rest
    expect(scrubText(glob, DEFAULT_PRIVACY)).toBe('inet6 2001:db8:1::* up');
    expect(scrubText(glob, off({ mask: false }))).toBe(glob);
    expect(scrubText(glob, off({ mask: false, macs: false }))).toBe('inet6 [mac] up');
    expect(scrubText(glob, off({ macs: false }))).toBe('inet6 [mac] up');
    expect(scrubText(glob, off({ ips: false }))).toBe('inet6 [ip] up');
    // not EUI-64: unchanged
    expect(scrubText('inet6 fd12:3456:789a::1:2:3:4 up', off({ macs: false }))).toBe('inet6 fd12:3456:789a::1:2:3:4 up');
  });

  it('masks addresses before a colon, after a label, link-local MACs and leaves IPv4-mapped to the IPv4 pass', () => {
    expect(scrubText('peer 2001:db8:1234::1: connection refused', DEFAULT_PRIVACY)).toBe(
      'peer 2001:db8:1234::*: connection refused',
    );
    expect(scrubText('addr:2001:db8::1 gw:2001:db8::2 inet6:2001:db8::3', DEFAULT_PRIVACY)).toBe(
      'addr:2001:db8:0::* gw:2001:db8:0::* inet6:2001:db8:0::*',
    );
    const ll = 'inet6 fe80::f24c:1dff:fe7e:3a91 up';
    expect(scrubText(ll, DEFAULT_PRIVACY)).toBe('inet6 fe80:0:0::* up');
    expect(scrubText(ll, off({ macs: false }))).toBe('inet6 [mac] up');
    expect(scrubText(ll, off({ ips: false }))).toBe('inet6 [ip] up');
    expect(scrubText(ll, off({ mask: false }))).toBe(ll);
    expect(scrubText('inet6 febf::1 up', DEFAULT_PRIVACY)).toBe('inet6 febf::1 up');
    expect(isPrivateIp('febf::1')).toBe(true);
    expect(isPrivateIp('fec0::1')).toBe(false);
    expect(scrubText('from ::ffff:192.168.1.5 and ::ffff:203.0.113.5', DEFAULT_PRIVACY)).toBe(
      'from ::ffff:192.168.1.5 and ::ffff:203.0.*.*',
    );
    expect(scrubText('from ::ffff:203.0.113.5', off({ ips: false }))).toBe('from ::ffff:[ip]');
  });

  it('never sends a secret, at any depth', () => {
    expect(
      stripSecrets({
        ssid: 'Home',
        key: 'hunter22',
        networks: [{ ssid: 'Guest', password: 'x', psk: 'y', sae_password: 'z', private_key: 'k', hidden: false }],
        gone: undefined,
      }),
    ).toEqual({ ssid: 'Home', networks: [{ ssid: 'Guest', hidden: false }] });
  });
});
