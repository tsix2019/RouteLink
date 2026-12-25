#!/usr/bin/env node
/*
 * Writes src/features/network-check/country-names.json: ISO 3166 code -> [English name, Chinese name], from
 * the ICU data of the Node.js that runs it (Intl.DisplayNames). The network check maps the country a lookup
 * service words ("澳大利亚", "Australia") back to its code to draw the flag; Hermes has no DisplayNames, so the
 * names ship as a table. Spellings the services use that ICU does not are aliases in countries.ts.
 * Usage: node scripts/gen-country-names.js
 */
const fs = require('fs');
const path = require('path');

const en = new Intl.DisplayNames(['en'], { type: 'region' });
const zh = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
// Grouping codes; withdrawn codes (DY = Dahomey, named Benin by ICU) are left out by the canonical-locale check.
const SKIP = new Set(['EU', 'EZ', 'UN', 'ZZ', 'AA']);

const out = {};
for (let a = 65; a <= 90; a++)
  for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    if (SKIP.has(code) || code[0] === 'Q' || (code[0] === 'X' && code !== 'XK')) continue;
    const name = en.of(code);
    if (name && name !== code && Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`) out[code] = [name, zh.of(code)];
  }

const file = path.join(path.dirname(require.resolve('./gen-country-names.js')), '..', 'src/features/network-check/country-names.json');
fs.writeFileSync(file, JSON.stringify(out, null, 0).replace(/\],/g, '],\n') + '\n');
console.log(`${Object.keys(out).length} countries -> ${path.relative(process.cwd(), file)}`);
