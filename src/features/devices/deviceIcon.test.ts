import { deviceIcon } from './deviceIcon';

const icon = (name: string, vendor: string | null = null, connection: 'wifi' | 'wired' | 'unknown' = 'wifi') =>
  deviceIcon({ name, hostname: undefined, vendor, connection });

it.each([
  ['iPhone-16-Pro', null, 'phone'],
  ['iPad', null, 'tablet'],
  ['MacBook-Air', null, 'laptop'],
  ['Living-Room-TV', null, 'tv'],
  ['HP-LaserJet', null, 'printer'],
  ['Nintendo-Switch', null, 'game'],
  ['Front-Camera', null, 'camera'],
  ['Echo-Dot', null, 'speaker'],
  ['Smart-Plug', null, 'plug'],
  ['NAS', null, 'server'],
  ['Desk-PC', null, 'desktop'],
  ['客厅电视', 'LG Electronics', 'wifi'],
  ['DA:A1:19:00:00:01', null, 'wifi'],
  ['Beijing Xiaomi Mobile Software', 'Beijing Xiaomi Mobile Software', 'phone'],
  ['box', 'Apple, Inc.', 'phone'],
  ['BRIGHTEN-JO', 'Micro-Star INTL', 'desktop'],
  ['chuangmi_camera_06', 'Beijing Xiaomi Mobile Software', 'camera'],
  ['DESKTOP-4F2K9QA', null, 'desktop'],
  ['MiTV-ABCD', 'Xiaomi Communications', 'tv'],

] as const)('%s (%s) → %s', (name, vendor, expected) => {
  expect(icon(name, vendor)).toBe(expected);
});

it('uses the vendor when the name says nothing', () => {
  expect(icon('unknown-host', 'Espressif')).toBe('plug');
  expect(icon('box', 'Synology')).toBe('server');
});

it('falls back to the connection type', () => {
  // "wired" is a guess (the client may be on another AP), so it gets the generic icon.
  expect(icon('box', null, 'wired')).toBe('unknownDevice');
  expect(icon('box', null, 'unknown')).toBe('unknownDevice');
});
