import table from './country-names.json';
import { countryCodeOf, countryOfRegion, flagEmoji, normalizeCountry, validCountryCode } from './countries';

describe('country flags', () => {
  it('maps English and Chinese names to ISO codes', () => {
    expect(countryCodeOf('Australia')).toBe('AU');
    expect(countryCodeOf('澳大利亚')).toBe('AU');
    expect(countryCodeOf('United States')).toBe('US');
    expect(countryCodeOf('United States of America')).toBe('US');
    expect(countryCodeOf('美国')).toBe('US');
    expect(countryCodeOf('The Netherlands')).toBe('NL');
    expect(countryCodeOf('Côte d’Ivoire')).toBe('CI');
    expect(countryCodeOf("Cote d'Ivoire")).toBe('CI');
    expect(countryCodeOf('Korea, Republic of')).toBe('KR');
    expect(countryCodeOf('韩国')).toBe('KR');
    expect(countryCodeOf('Turkey')).toBe('TR');
    expect(countryCodeOf('日本')).toBe('JP');
    expect(countryCodeOf('  germany ')).toBe('DE');
    expect(countryCodeOf('')).toBeUndefined();
    expect(countryCodeOf('局域网')).toBeUndefined();
    expect(countryCodeOf(42)).toBeUndefined();
  });

  it('gives Hong Kong, Macao and Taiwan their own flag when worded as 中国 + region', () => {
    expect(countryOfRegion('中国', '香港')).toBe('HK');
    expect(countryOfRegion('中国', '澳门')).toBe('MO');
    expect(countryOfRegion('中国', '台湾')).toBe('TW');
    expect(countryOfRegion('中国', '上海')).toBe('CN');
    expect(countryOfRegion('中国', undefined)).toBe('CN');
    expect(countryOfRegion('Japan', 'Tokyo')).toBe('JP');
  });

  it('draws flags from regional indicators', () => {
    expect(flagEmoji('AU')).toBe('\u{1F1E6}\u{1F1FA}');
    expect(flagEmoji('cn')).toBe('\u{1F1E8}\u{1F1F3}');
    expect(flagEmoji('ZZ')).toBeUndefined();
    expect(flagEmoji(undefined)).toBeUndefined();
    expect(validCountryCode('A1')).toBeUndefined();
  });

  it('has no name that two countries share', () => {
    const seen = new Map<string, string>();
    for (const [code, list] of Object.entries(table as Record<string, string[]>))
      for (const n of list) {
        const key = normalizeCountry(n);
        expect([key, seen.get(key) ?? code]).toEqual([key, code]);
        seen.set(key, code);
      }
  });
});
