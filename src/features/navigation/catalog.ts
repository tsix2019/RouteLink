import { Platform } from 'react-native';

import { i18n } from '@/i18n';
import type { IconName } from '@/ui/Icon';

import { tabOfPath, type TabName } from './tabs';

/**
 * Every page a user may look for by name, for the search on the More tab. `title` is an i18n key; the
 * search matches it in both languages, so "wifi" finds 无线 pages in Chinese too. `keywords` are extra
 * terms in either language. Pages that read the router (`router: true`) are only offered with one.
 */
/** An i18n key; catalog.test.ts checks each one exists in both languages. */
export type TextKey = string;

export interface Destination {
  title: TextKey;
  icon: IconName;
  path: string;
  /** The tab or group it is listed under, an i18n key. */
  section: TextKey;
  keywords?: string[];
  router?: boolean;
  platform?: 'android' | 'ios';
}

const R = { router: true } as const;

export const DESTINATIONS: Destination[] = [
  // Devices and Wi-Fi.
  { title: 'devices:intruders', icon: 'shield', path: '/devices/intruders', section: 'tabs.devices', ...R },
  {
    title: 'wireless:scan',
    icon: 'scan',
    path: '/wireless/scan',
    section: 'tabs.wireless',
    keywords: ['wifi', 'survey'],
    ...R,
  },
  {
    title: 'overview:actions.wifiQr',
    icon: 'qrcode',
    path: '/wifi-qr',
    section: 'tabs.wireless',
    keywords: ['wifi', 'password', '密码'],
    ...R,
  },
  {
    title: 'wireless:tools.signal',
    icon: 'antenna',
    path: '/wireless/tools/signal',
    section: 'tabs.wireless',
    keywords: ['wifi', 'rssi'],
    ...R,
  },
  {
    title: 'wireless:tools.channels',
    icon: 'chart',
    path: '/wireless/tools/channels',
    section: 'tabs.wireless',
    keywords: ['wifi'],
    ...R,
  },
  {
    title: 'wireless:tools.security',
    icon: 'shield',
    path: '/wireless/tools/security',
    section: 'tabs.wireless',
    keywords: ['wifi', 'wpa'],
    ...R,
  },
  {
    title: 'roaming:row',
    icon: 'sync',
    path: '/wireless/roaming',
    section: 'tabs.wireless',
    keywords: ['wifi', 'mesh', '802.11r'],
    ...R,
  },
  {
    title: 'wireless:guest.row',
    icon: 'guest',
    path: '/wireless/guest',
    section: 'tabs.wireless',
    keywords: ['wifi'],
    ...R,
  },
  {
    title: 'wireless:schedule.row',
    icon: 'moon',
    path: '/wireless/schedule',
    section: 'tabs.wireless',
    keywords: ['wifi'],
    ...R,
  },
  // Network.
  { title: 'traffic:title', icon: 'chart', path: '/network/traffic', section: 'tabs.network', ...R },
  { title: 'traffic:wan.title', icon: 'calendar', path: '/network/traffic/wan', section: 'tabs.network', ...R },
  { title: 'diagnostics:entries.diagnose', icon: 'pulse', path: '/network/diagnostics', section: 'tabs.network', ...R },
  {
    title: 'diagnostics:entries.tools',
    icon: 'terminal',
    path: '/network/diagnostics/tools',
    section: 'tabs.network',
    keywords: ['ping', 'traceroute', 'nslookup'],
    ...R,
  },
  {
    title: 'diagnostics:entries.latency',
    icon: 'timer',
    path: '/network/diagnostics/latency',
    section: 'tabs.network',
    keywords: ['ping'],
    ...R,
  },
  {
    title: 'network:wanHistory.title',
    icon: 'schedule',
    path: '/network/wan-history',
    section: 'tabs.network',
    keywords: ['ip', 'ipv6', 'pppoe', '公网', '重拨'],
    ...R,
  },
  {
    title: 'diagnostics:entries.speed',
    icon: 'speed',
    path: '/network/diagnostics/speed',
    section: 'tabs.network',
    ...R,
  },
  { title: 'network:ports.title', icon: 'ethernet', path: '/network/ports', section: 'tabs.network', ...R },
  { title: 'network:routes.title', icon: 'route', path: '/network/routes', section: 'tabs.network', ...R },
  { title: 'network:vlan.title', icon: 'vlan', path: '/network/vlan', section: 'tabs.network', ...R },
  {
    title: 'network:firewall.title',
    icon: 'firewall',
    path: '/network/firewall',
    section: 'tabs.network',
    keywords: ['nat', 'port forward', '端口转发'],
    ...R,
  },
  {
    title: 'network:connections.title',
    icon: 'connections',
    path: '/network/connections',
    section: 'tabs.network',
    keywords: ['conntrack'],
    ...R,
  },
  {
    title: 'network:wireguard.title',
    icon: 'vpn',
    path: '/network/wireguard',
    section: 'tabs.network',
    keywords: ['vpn'],
    ...R,
  },
  {
    title: 'network:openvpn.title',
    icon: 'lock',
    path: '/network/openvpn',
    section: 'tabs.network',
    keywords: ['vpn'],
    ...R,
  },
  { title: 'network:ddns.title', icon: 'globe', path: '/network/ddns', section: 'tabs.network', ...R },
  {
    title: 'network:sqm.title',
    icon: 'speed',
    path: '/network/sqm',
    section: 'tabs.network',
    keywords: ['qos', 'bufferbloat'],
    ...R,
  },
  { title: 'network:adblock.title', icon: 'adblock', path: '/network/adblock', section: 'tabs.network', ...R },
  { title: 'remote:title', icon: 'link', path: '/network/remote', section: 'tabs.network', ...R },
  { title: 'proxy:title', icon: 'shield', path: '/network/proxy', section: 'tabs.network', ...R },
  // Router (More).
  {
    title: 'more:system',
    icon: 'settings',
    path: '/more/system',
    section: 'more:router',
    keywords: ['password', 'timezone', '密码', '时区'],
    ...R,
  },
  { title: 'more:services', icon: 'services', path: '/more/services', section: 'more:software', ...R },
  { title: 'more:processes', icon: 'process', path: '/more/processes', section: 'more:software', ...R },
  {
    title: 'more:packages',
    icon: 'package',
    path: '/more/packages',
    section: 'more:software',
    keywords: ['opkg', 'apk'],
    ...R,
  },
  { title: 'more:cron', icon: 'schedule', path: '/more/cron', section: 'more:software', keywords: ['cron'], ...R },
  {
    title: 'storage:entry',
    icon: 'storage',
    path: '/more/storage',
    section: 'more:software',
    keywords: ['usb', 'samba'],
    ...R,
  },
  { title: 'more:leds', icon: 'light', path: '/more/leds', section: 'more:software', keywords: ['led'], ...R },
  { title: 'more:security.title', icon: 'shield', path: '/more/security', section: 'more:router', ...R },
  { title: 'more:logs', icon: 'logs', path: '/more/logs', section: 'more:router', keywords: ['syslog', 'dmesg'], ...R },
  {
    title: 'timeline:title',
    icon: 'calendar',
    path: '/more/timeline',
    section: 'more:router',
    keywords: ['events', 'history', 'activity', '动态', '记录'],
    ...R,
  },
  { title: 'agent:title', icon: 'plugin', path: '/more/agent', section: 'more:router', keywords: ['routelinkd'], ...R },
  {
    title: 'assistant:title',
    icon: 'assistant',
    path: '/assistant',
    section: 'more:tools',
    keywords: ['ai', 'chat'],
    ...R,
  },
  {
    title: 'terminal:entry',
    icon: 'terminal',
    path: '/terminal',
    section: 'more:tools',
    keywords: ['ssh', 'shell'],
    ...R,
  },
  { title: 'more:wol', icon: 'bolt', path: '/more/wol', section: 'more:tools', keywords: ['wol'], ...R },
  {
    title: 'more:backup',
    icon: 'backup',
    path: '/more/backup',
    section: 'more:maintenance',
    keywords: ['restore'],
    ...R,
  },
  {
    title: 'more:firmware',
    icon: 'firmware',
    path: '/more/firmware',
    section: 'more:maintenance',
    keywords: ['sysupgrade'],
    ...R,
  },
  // App.
  { title: 'more:manageRouters', icon: 'router', path: '/more/routers', section: 'more:app' },
  { title: 'settings:app', icon: 'settings', path: '/more/settings', section: 'more:app' },
  {
    title: 'settings:language.title',
    icon: 'language',
    path: '/more/settings',
    section: 'settings:app',
    keywords: ['language'],
  },
  {
    title: 'settings:theme.title',
    icon: 'appearance',
    path: '/more/settings',
    section: 'settings:app',
    keywords: ['dark', 'theme', '深色'],
  },
  { title: 'settings:refresh.title', icon: 'timer', path: '/more/settings', section: 'settings:app' },
  { title: 'settings:notify.title', icon: 'bell', path: '/more/notifications', section: 'settings:app' },
  {
    title: 'settings:widgets.title',
    icon: 'widget',
    path: '/more/widgets',
    section: 'settings:app',
    platform: 'android',
  },
  {
    title: 'applock:title',
    icon: 'lock',
    path: '/more/app-lock',
    section: 'settings:app',
    keywords: ['face id', 'fingerprint', '指纹'],
  },
  {
    title: 'assistant:settings',
    icon: 'assistant',
    path: '/more/assistant',
    section: 'settings:app',
    keywords: ['ai', 'api key'],
  },
  { title: 'netcheck:settings.title', icon: 'speed', path: '/more/settings', section: 'settings:app' },
  { title: 'settings:demo.title', icon: 'demo', path: '/more/settings', section: 'settings:app', keywords: ['demo'] },
  { title: 'more:about', icon: 'about', path: '/more/about', section: 'more:app', keywords: ['version', '版本'] },
  { title: 'more:update', icon: 'download', path: '/more/update', section: 'more:app', keywords: ['update', '升级'] },
];

const fold = (s: string) => s.toLocaleLowerCase().replace(/[\s·・\-_/()（）]+/g, '');

/** The pages matching a query, best first: title starts, then title contains, then keyword matches. */
export function searchDestinations(
  query: string,
  { hasRouter, platform = Platform.OS }: { hasRouter: boolean; platform?: string },
): (Destination & { tab: TabName | null })[] {
  const q = fold(query);
  if (!q) return [];
  const scored: { d: Destination; score: number }[] = [];
  for (const d of DESTINATIONS) {
    if (d.platform && d.platform !== platform) continue;
    if (d.router && !hasRouter) continue;
    const titles = (['zh-CN', 'en'] as const).map((lng) => fold(String(i18n.t(d.title as never, { lng } as never))));
    let score = 0;
    if (titles.some((s) => s.startsWith(q))) score = 3;
    else if (titles.some((s) => s.includes(q))) score = 2;
    else if (d.keywords?.some((k) => fold(k).includes(q))) score = 1;
    if (score) scored.push({ d, score });
  }
  return scored.sort((a, b) => b.score - a.score).map(({ d }) => ({ ...d, tab: tabOfPath(d.path) }));
}
