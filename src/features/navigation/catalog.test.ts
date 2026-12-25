import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { i18n, initI18n } from '@/i18n';

import { DESTINATIONS, searchDestinations } from './catalog';

beforeAll(() => initI18n('en'));

const APP = join(__dirname, '../../app');
const TABS = join(APP, '(tabs)/(overview,devices,wireless,network,more)');

/** The route file a path opens: '/network/traffic' → …/network/traffic(.tsx|/index.tsx). */
const routeExists = (path: string) => {
  const base = /^\/(overview|devices|wireless|network|more)(\/|$)/.test(path) ? TABS : APP;
  const p = join(base, path);
  return existsSync(`${p}.tsx`) || existsSync(join(p, 'index.tsx'));
};

describe('page catalog', () => {
  it('names real pages and texts in both languages', () => {
    for (const d of DESTINATIONS) {
      expect([d.path, routeExists(d.path)]).toEqual([d.path, true]);
      for (const lng of ['en', 'zh-CN']) {
        expect([d.title, i18n.exists(d.title, { lng })]).toEqual([d.title, true]);
        expect([d.section, i18n.exists(d.section, { lng })]).toEqual([d.section, true]);
      }
    }
  });

  it('finds pages by either language and by keyword, best match first', () => {
    const titles = (q: string) => searchDestinations(q, { hasRouter: true, platform: 'ios' }).map((d) => d.path);
    expect(titles('firewall')[0]).toBe('/network/firewall');
    expect(titles('防火墙')[0]).toBe('/network/firewall');
    expect(titles('ssh')).toContain('/terminal');
    expect(titles('vpn')).toEqual(expect.arrayContaining(['/network/wireguard', '/network/openvpn']));
    expect(titles('')).toEqual([]);
  });

  it('leaves out router pages without a router and pages of the other platform', () => {
    const paths = searchDestinations('widget', { hasRouter: false, platform: 'ios' }).map((d) => d.path);
    expect(paths).not.toContain('/more/widgets');
    expect(searchDestinations('packages', { hasRouter: false })).toEqual([]);
    expect(searchDestinations('widget', { hasRouter: false, platform: 'android' }).map((d) => d.path)).toContain(
      '/more/widgets',
    );
  });
});
