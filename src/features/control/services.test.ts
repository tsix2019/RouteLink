import { appOf, SERVICES, serviceOf, siteOf } from './services';

describe('serviceOf', () => {
  it.each([
    ['wx.qq.com', 'wechat'],
    ['szextshort.weixin.qq.com', 'wechat'],
    ['v.qq.com', 'tencentvideo'],
    ['qq.com', 'qq'],
    ['p3-pc.douyinpic.com', 'douyin'],
    ['v16-webapp.tiktok.com', 'tiktok'],
    ['upos-sz-mirrorcos.bilivideo.com', 'bilibili'],
    ['rr3---sn-i3b7knld.googlevideo.com', 'youtube'],
    ['yt3.ggpht.com', 'youtube'],
    ['lh3.ggpht.com', 'google'],
    ['ipv4-c001.1.nflxvideo.net', 'netflix'],
    ['gateway.icloud.com', 'apple'],
    ['content1.steamcontent.com', 'steam'],
    ['img.alicdn.com', 'taobao'],
    ['music.163.com', 'neteasemusic'],
    ['mail.163.com', 'netease'],
    ['update.code.visualstudio.com', 'microsoft'],
    ['WWW.BILIBILI.COM.', 'bilibili'],
  ])('%s → %s', (host, id) => {
    expect(serviceOf(host)?.id).toBe(id);
  });

  it('matches whole labels only and leaves unknown names alone', () => {
    expect(serviceOf('notqq.com')).toBeUndefined();
    expect(serviceOf('qq.com.evil.example')).toBeUndefined();
    expect(serviceOf('iot-api.example-camera.com')).toBeUndefined();
    expect(serviceOf('com')).toBeUndefined();
    expect(serviceOf('')).toBeUndefined();
    expect(serviceOf(undefined)).toBeUndefined();
  });
});

describe('siteOf', () => {
  it.each([
    ['a.b.example.com', 'example.com'],
    ['example.com', 'example.com'],
    ['www.example.com.cn', 'example.com.cn'],
    ['cdn.example.co.uk', 'example.co.uk'],
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8::1', '2001:db8::1'],
    ['localhost', 'localhost'],
  ])('%s → %s', (host, site) => expect(siteOf(host)).toBe(site));
});

describe('appOf', () => {
  it('names a service in the UI language and groups unknown names by site', () => {
    expect(appOf('wx.qq.com', 'zh-CN')).toMatchObject({ key: 'svc:wechat', label: '微信' });
    expect(appOf('wx.qq.com', 'en')).toMatchObject({ key: 'svc:wechat', label: 'WeChat' });
    expect(appOf('iot-api.example-camera.com', 'en')).toEqual({
      key: 'site:example-camera.com',
      label: 'example-camera.com',
    });
  });
});

describe('the service table', () => {
  it('has unique ids and domains, colours and short marks', () => {
    const ids = SERVICES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const domains = SERVICES.flatMap((s) => s.domains);
    expect(new Set(domains).size).toBe(domains.length);
    for (const s of SERVICES) {
      expect(s.color).toMatch(/^#[0-9A-F]{6}$/i);
      expect([...s.mark].length).toBeGreaterThanOrEqual(1);
      expect([...s.mark].length).toBeLessThanOrEqual(3);
      expect(s.en && s.zh).toBeTruthy();
      for (const d of s.domains) expect(d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
  });
});
