#!/usr/bin/env node
/*
 * Copies the app's table of well-known services (src/features/control/services.json) into the LuCI app
 * (openwrt/luci-app-routelink/.../routelink/insights.js), between its BEGIN/END SERVICES markers.
 * src/features/control/luci-insights.test.ts fails while the two differ. Usage: node scripts/sync-luci-services.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(path.dirname(require.resolve('./sync-luci-services.js')), '..');
const table = path.join(root, 'src/features/control/services.json');
const target = path.join(root, 'openwrt/luci-app-routelink/htdocs/luci-static/resources/routelink/insights.js');

/** The LuCI file with `services` written between the markers (one service per line, tab indented). */
function render(source, services) {
  const begin = source.indexOf('/* BEGIN SERVICES');
  const end = source.indexOf('/* END SERVICES */');
  if (begin < 0 || end < begin) throw new Error(`${target}: SERVICES markers not found`);
  const head = source.slice(0, source.indexOf('\n', begin) + 1);
  const body = `var SERVICES = [\n${services.map((s) => `\t${JSON.stringify(s)}`).join(',\n')}\n];\n`;
  return head + body + source.slice(end);
}

if (require.main === module) {
  const services = JSON.parse(fs.readFileSync(table, 'utf8'));
  const source = fs.readFileSync(target, 'utf8');
  const next = render(source, services);
  if (next === source) console.log('LuCI services table is up to date');
  else {
    fs.writeFileSync(target, next);
    console.log(`Wrote ${services.length} services to ${path.relative(root, target)}`);
  }
}

module.exports = { render };
