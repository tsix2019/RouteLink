import {
  CONTACTED_HOSTS,
  hostOf,
  joinLocation,
  latencyLevel,
  looksLikeIp,
  parseBilibili,
  parseIpify,
  parseIpip,
  parseIpSb,
  splitVerdict,
  type IpResult,
} from './checks';
import { demoLatency, demoPublicIps } from './demo';
import { checkPublicIps, measureSite, type Fetch } from './run';

describe('parsers', () => {
  it('reads Bilibili getIpInfo', () => {
    const body = {
      code: 0,
      msg: '0',
      message: '0',
      data: {
        addr: '203.0.113.24',
        country: '中国',
        province: '上海',
        city: '上海',
        isp: '电信',
        latitude: '31.2',
        longitude: '121.4',
      },
    };
    expect(parseBilibili(body)).toEqual({ ip: '203.0.113.24', location: '中国 上海 电信', countryCode: 'CN' });
    expect(parseBilibili({ code: -101, data: {} })).toBeNull();
    expect(parseBilibili({ code: 0, data: { addr: 'not an ip' } })).toBeNull();
  });

  it('reads IPIP.NET', () => {
    const body = { ret: 'ok', data: { ip: '203.0.113.24', location: ['中国', '广东', '深圳', '', '移动'] } };
    expect(parseIpip(body)).toEqual({ ip: '203.0.113.24', location: '中国 广东 深圳 移动', countryCode: 'CN' });
    expect(parseIpip({ ret: 'err', msg: 'x' })).toBeNull();
    expect(parseIpip({ ret: 'ok', data: { ip: '203.0.113.24' } })).toEqual({ ip: '203.0.113.24' });
  });

  it('reads IP.SB geoip', () => {
    const body = {
      ip: '198.51.100.7',
      country: 'Japan',
      country_code: 'JP',
      region: 'Tokyo',
      city: 'Tokyo',
      isp: 'Example Cloud',
      organization: 'Example Cloud KK',
      asn: 64500,
      timezone: 'Asia/Tokyo',
    };
    expect(parseIpSb(body)).toEqual({
      ip: '198.51.100.7',
      location: 'Japan Tokyo Example Cloud',
      countryCode: 'JP',
    });
    expect(parseIpSb({ ip: '2001:db8::1', country: 'Germany', organization: 'Org' })).toEqual({
      ip: '2001:db8::1',
      location: 'Germany Org',
      countryCode: 'DE',
    });
    expect(parseIpSb('<html>')).toBeNull();
  });

  it('finds the country for the flag', () => {
    // The user's screenshot: the same Sydney address as worded by each service.
    expect(
      parseBilibili({ code: 0, data: { addr: '203.0.113.9', country: '澳大利亚', province: '新南威尔士州', city: '悉尼' } }),
    ).toMatchObject({ countryCode: 'AU' });
    expect(
      parseIpip({ ret: 'ok', data: { ip: '203.0.113.9', location: ['澳大利亚', '新南威尔士州', '悉尼', '', ''] } }),
    ).toMatchObject({ countryCode: 'AU' });
    expect(parseIpSb({ ip: '203.0.113.9', country: 'Australia', region: 'New South Wales' })).toMatchObject({
      countryCode: 'AU',
    });
    // Hong Kong comes as 中国 + 香港 from the Chinese services, HK from IP.SB.
    expect(parseIpip({ ret: 'ok', data: { ip: '203.0.113.9', location: ['中国', '香港', '', '', ''] } })).toMatchObject({
      countryCode: 'HK',
    });
    expect(parseBilibili({ code: 0, data: { addr: '203.0.113.9', country: '香港' } })).toMatchObject({
      countryCode: 'HK',
    });
    expect(parseIpSb({ ip: '203.0.113.9', country: 'Hong Kong', country_code: 'hk' })).toMatchObject({
      countryCode: 'HK',
    });
    // A code we do not know and a name we cannot place give no flag.
    expect(parseIpSb({ ip: '203.0.113.9', country: 'Atlantis', country_code: 'ZZ' })?.countryCode).toBeUndefined();
    expect(parseBilibili({ code: 0, data: { addr: '203.0.113.9', country: '局域网' } })?.countryCode).toBeUndefined();
  });

  it('reads IPIFY', () => {
    expect(parseIpify({ ip: '198.51.100.7' })).toEqual({ ip: '198.51.100.7' });
    expect(parseIpify({})).toBeNull();
    expect(parseIpify(null)).toBeNull();
  });

  it('checks addresses and joins locations', () => {
    expect(looksLikeIp('1.2.3.4')).toBe(true);
    expect(looksLikeIp('1.2.3.400')).toBe(false);
    expect(looksLikeIp('2001:db8::1')).toBe(true);
    expect(looksLikeIp('example.com')).toBe(false);
    expect(joinLocation(['', ' ', null, 3])).toBeUndefined();
  });

  it('lists the hosts it contacts', () => {
    expect(hostOf('https://api.ipify.org?format=json')).toBe('api.ipify.org');
    expect(CONTACTED_HOSTS).toEqual(
      expect.arrayContaining(['myip.ipip.net', 'api.ip.sb', 'api.ipify.org', 'www.baidu.com', 'github.com']),
    );
  });
});

describe('splitVerdict', () => {
  const ok = (id: IpResult['id'], ip: string): IpResult => ({ id, ok: true, info: { ip } });
  const fail = (id: IpResult['id']): IpResult => ({ id, ok: false });

  it('sees one exit when the IPs match', () => {
    expect(splitVerdict([ok('bilibili', '1.1.1.1'), ok('ipip', '1.1.1.1'), ok('ipsb', '1.1.1.1')])).toBe('same');
    // Any shared address counts, even if another service saw IPv6.
    expect(splitVerdict([ok('ipip', '1.1.1.1'), ok('ipsb', '2001:db8::1'), ok('ipify', '1.1.1.1')])).toBe('same');
  });

  it('sees split routing when domestic and international differ', () => {
    expect(splitVerdict(demoPublicIps())).toBe('split');
    expect(splitVerdict([ok('ipip', '1.1.1.1'), fail('bilibili'), fail('ipsb'), ok('ipify', '9.9.9.9')])).toBe(
      'split',
    );
  });

  it('does not compare IPv4 with IPv6', () => {
    expect(splitVerdict([ok('ipip', '1.1.1.1'), ok('ipsb', '2001:db8::1'), fail('ipify')])).toBe('unknown');
  });

  it('reports unreachable international services', () => {
    expect(splitVerdict([ok('ipip', '1.1.1.1'), fail('ipsb'), fail('ipify')])).toBe('intl-blocked');
  });

  it('cannot tell without domestic results', () => {
    expect(splitVerdict([fail('ipip'), fail('bilibili'), ok('ipsb', '1.1.1.1')])).toBe('unknown');
    expect(splitVerdict([])).toBe('unknown');
  });
});

describe('latencyLevel', () => {
  it('colours by thresholds', () => {
    expect(latencyLevel(12)).toBe('good');
    expect(latencyLevel(299)).toBe('good');
    expect(latencyLevel(300)).toBe('warning');
    expect(latencyLevel(999)).toBe('warning');
    expect(latencyLevel(1000)).toBe('bad');
    expect(latencyLevel(null)).toBe('bad');
    expect(latencyLevel(undefined)).toBe('bad');
  });
});

describe('runners', () => {
  const json = (body: unknown, status = 200) =>
    ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

  it('marks only the failing source', async () => {
    const doFetch = jest.fn(async (url: string) => {
      if (url.includes('ipip')) return json({ ret: 'ok', data: { ip: '1.1.1.1', location: ['中国'] } });
      if (url.includes('ip.sb')) throw new TypeError('Network request failed');
      if (url.includes('ipify')) return json({ ip: '9.9.9.9' });
      return json({}, 500);
    }) as unknown as Fetch;
    const results = await checkPublicIps(doFetch);
    expect(results).toEqual([
      { id: 'bilibili', ok: false },
      { id: 'ipip', ok: true, info: { ip: '1.1.1.1', location: '中国', countryCode: 'CN' } },
      { id: 'ipsb', ok: false },
      { id: 'ipify', ok: true, info: { ip: '9.9.9.9' } },
    ]);
  });

  it('times the response and treats failures as null', async () => {
    let t = 1000;
    const now = () => t;
    const site = { id: 'github', region: 'international', url: 'https://github.com/favicon.ico' } as const;
    const slow = (async () => {
      t += 180;
      return json(null, 404);
    }) as unknown as Fetch;
    expect(await measureSite(site, slow, now)).toEqual({ id: 'github', ms: 180 });
    const broken = (async () => {
      throw new Error('aborted');
    }) as unknown as Fetch;
    expect(await measureSite(site, broken, now)).toEqual({ id: 'github', ms: null });
  });

  it('gives up after the timeout', async () => {
    jest.useFakeTimers();
    try {
      const hang = ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })) as unknown as Fetch;
      const site = { id: 'youtube', region: 'international', url: 'https://www.youtube.com/generate_204' } as const;
      const p = measureSite(site, hang);
      jest.advanceTimersByTime(5_000);
      expect(await p).toEqual({ id: 'youtube', ms: null });
    } finally {
      jest.useRealTimers();
    }
  });

  it('has canned demo latency for every site', () => {
    const r = demoLatency(() => 0.5);
    expect(r.map((x) => x.id)).toEqual(['baidu', 'netease', 'github', 'youtube', 'google']);
    expect(r.every((x) => typeof x.ms === 'number' && x.ms > 0)).toBe(true);
  });
});
