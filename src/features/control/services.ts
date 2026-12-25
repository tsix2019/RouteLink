import type { AppLanguage } from '@/i18n';

import table from './services.json';

/**
 * Well-known apps and services by domain, so the rankings can show "WeChat" with a badge instead of
 * "wx.qq.com". Only a bundled table: the app never fetches favicons (it talks to the user's routers only).
 * The LuCI app carries the same table (openwrt/luci-app-routelink/.../routelink/services.js, kept in sync
 * by scripts/sync-luci-services.js and checked by services.test.ts).
 */
export interface Service {
  id: string;
  en: string;
  zh: string;
  /** Badge background. */
  color: string;
  /** One to three characters drawn on the badge. */
  mark: string;
  /** Domains (and everything below them) that belong to the service. */
  domains: string[];
}

export const SERVICES: readonly Service[] = table;

const BY_DOMAIN = new Map<string, Service>();
for (const s of SERVICES) for (const d of s.domains) BY_DOMAIN.set(d, s);

const clean = (host: string) => host.trim().toLowerCase().replace(/\.$/, '');

/** The service a host name belongs to; the longest matching domain wins (wx.qq.com is WeChat, not QQ). */
export function serviceOf(host: string | undefined): Service | undefined {
  if (!host) return undefined;
  const labels = clean(host).split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const s = BY_DOMAIN.get(labels.slice(i).join('.'));
    if (s) return s;
  }
  return undefined;
}

/** Second-level labels under which names are registered one level deeper (example.com.cn, example.co.uk). */
const SECOND_LEVEL = new Set(['com', 'net', 'org', 'gov', 'edu', 'co', 'ac', 'or', 'ne', 'go']);

/** "upos-sz.example.com.cn" → "example.com.cn": the part a site registers, to group unknown names. */
export function siteOf(host: string): string {
  const name = clean(host);
  if (/^[\d.]+$/.test(name) || name.includes(':')) return name; // an address
  const labels = name.split('.');
  if (labels.length <= 2) return name;
  const n = SECOND_LEVEL.has(labels[labels.length - 2]) && labels[labels.length - 1].length === 2 ? 3 : 2;
  return labels.slice(-n).join('.');
}

export const serviceName = (s: Service, lang: AppLanguage) => (lang === 'zh-CN' ? s.zh : s.en);

/** What a ranking groups a name under: its service, or the registered site for unknown names. */
export interface AppKey {
  key: string;
  label: string;
  service?: Service;
}

export function appOf(host: string, lang: AppLanguage): AppKey {
  const service = serviceOf(host);
  if (service) return { key: `svc:${service.id}`, label: serviceName(service, lang), service };
  const site = siteOf(host);
  return { key: `site:${site}`, label: site };
}
