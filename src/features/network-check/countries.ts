import table from './country-names.json';

/**
 * Country flags for the network check: lookup services give a country name (Bilibili and IPIP.NET in
 * Chinese, IP.SB in English, which also sends the ISO code). Names map back to ISO 3166 codes through
 * the ICU names in country-names.json (scripts/gen-country-names.js) plus the spellings below.
 */

/** Spellings the services use that ICU words differently. */
const ALIASES: Record<string, string> = {
  'hong kong': 'HK',
  香港: 'HK',
  中国香港: 'HK',
  macau: 'MO',
  macao: 'MO',
  澳门: 'MO',
  中国澳门: 'MO',
  中国台湾: 'TW',
  usa: 'US',
  'united states of america': 'US',
  uk: 'GB',
  'great britain': 'GB',
  korea: 'KR',
  'republic of korea': 'KR',
  'korea, republic of': 'KR',
  南韩: 'KR',
  'russian federation': 'RU',
  'viet nam': 'VN',
  'czech republic': 'CZ',
  turkey: 'TR',
  'iran, islamic republic of': 'IR',
  burma: 'MM',
  myanmar: 'MM',
  'ivory coast': 'CI',
  palestine: 'PS',
  巴勒斯坦: 'PS',
  'syrian arab republic': 'SY',
  "lao people's democratic republic": 'LA',
  'moldova, republic of': 'MD',
  'tanzania, united republic of': 'TZ',
  'holy see': 'VA',
  'vatican city state': 'VA',
  macedonia: 'MK',
  swaziland: 'SZ',
  'cape verde': 'CV',
};

/** Lower case without accents, "the" or punctuation, so "The Netherlands" and "netherlands" meet. */
export function normalizeCountry(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[’'.()（）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

let byName: Map<string, string> | undefined;

function names(): Map<string, string> {
  if (byName) return byName;
  byName = new Map();
  for (const [code, list] of Object.entries(table as Record<string, string[]>))
    for (const n of list) byName.set(normalizeCountry(n), code);
  for (const [n, code] of Object.entries(ALIASES)) byName.set(normalizeCountry(n), code);
  return byName;
}

/** ISO 3166 alpha-2 code of a country name in English or Chinese, or undefined when unknown. */
export function countryCodeOf(name: unknown): string | undefined {
  if (typeof name !== 'string' || !name.trim()) return undefined;
  return names().get(normalizeCountry(name));
}

/** A code as sent by a service ("au", "AU"), or undefined when it is not one we know. */
export function validCountryCode(code: unknown): string | undefined {
  if (typeof code !== 'string') return undefined;
  const c = code.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c in (table as Record<string, unknown>) ? c : undefined;
}

/**
 * The country of a "country, province" pair as Chinese services word it: Hong Kong, Macao and Taiwan
 * come as 中国 + the region, and get their own code (as IP.SB gives them) so they show their own flag.
 */
export function countryOfRegion(country: unknown, province: unknown): string | undefined {
  const code = countryCodeOf(country);
  if (code === 'CN' && typeof province === 'string') {
    const sub = countryCodeOf(province);
    if (sub === 'HK' || sub === 'MO' || sub === 'TW') return sub;
  }
  return code;
}

/** The flag emoji of a code: two regional indicator symbols ("AU" → 🇦🇺). */
export function flagEmoji(code: string | undefined): string | undefined {
  const c = validCountryCode(code);
  if (!c) return undefined;
  return String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}
