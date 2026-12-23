import type { Client } from '@/api/services/clients';
import type { IconName } from '@/ui/Icon';

const RULES: [RegExp, IconName][] = [
  [/\b(ipad|tablet|kindle|galaxy-?tab|matepad|mi-?pad)\b/, 'tablet'],
  [/\b(iphone|android|pixel|galaxy|redmi|oneplus|oppo|vivo|honor|phone|mi-?\d+)\b/, 'phone'],
  [/\b(macbook|laptop|notebook|thinkpad|xps|surface|matebook|zenbook|lenovo)\b/, 'laptop'],
  [/\b(tv|mitv|television|roku|chromecast|fire-?tv|bravia|apple-?tv|appletv|shield|tvbox|box-?tv)\b/, 'tv'],
  [/\b(printer|laserjet|officejet|epson|canon|brother|hp)\b/, 'printer'],
  [/\b(switch|playstation|ps[345]|xbox|nintendo|steam-?deck|sony interactive)\b/, 'game'],
  [/\b(cam|camera|ipc|hikvision|dahua|doorbell|chuangmi|ezviz|imilab)\b/, 'camera'],
  [/\b(echo|sonos|homepod|speaker|nest-?(mini|audio)|soundbar)\b/, 'speaker'],
  [/\b(plug|socket|tuya|shelly|espressif|esp\d*|sonoff|bulb|light|yeelink|lumi|zhimi|roborock|dreame|midea|gree)\b/, 'plug'],
  [/\b(nas|synology|qnap|server|unraid|truenas)\b/, 'server'],
  [/\b(pc|desktop|imac|mac-?mini|workstation|tower|intel|dell|micro-star|msi|desktop-[a-z0-9]+)\b/, 'desktop'],
  // Vendor-only guesses (OUI names), checked after every model / hostname rule.
  [/\b(asustek|hon hai|liteon|azurewave|realtek)\b/, 'laptop'],
  [/\b(apple|xiaomi|huawei|samsung|meizu|realme|zte|motorola|nokia|transsion|guangdong oppo|vivo mobile)\b/, 'phone'],
];

/**
 * Rough device type from names and vendor. Without a match a Wi-Fi client gets the Wi-Fi icon; anything else
 * gets the generic icon, because "wired" only means "not in this router's assoc list" (it may be on another AP).
 */
export function deviceIcon(client: Pick<Client, 'name' | 'hostname' | 'vendor' | 'connection'>): IconName {
  const text = [client.name, client.hostname, client.vendor]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[_.]/g, '-');
  for (const [re, icon] of RULES) if (re.test(text)) return icon;
  return client.connection === 'wifi' ? 'wifi' : 'unknownDevice';
}
