import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * The repository is public: tracked files must not carry real hardware addresses, home subnets, personal
 * paths or e-mail addresses. Heuristics after homelab-os; made-up values pass, anything else that has to stay
 * goes in ALLOWED with the reason it is not personal data.
 */

type Kind = 'mac' | 'ip' | 'path' | 'email';

interface Hit {
  kind: Kind;
  value: string;
}

interface Allowed {
  kind: Kind;
  value: RegExp;
  /** Only in these files (repo-relative, forward slashes). */
  file?: RegExp;
  reason: string;
}

const ALLOWED: Allowed[] = [
  {
    kind: 'ip',
    value: /^192\.168\.8\.\d{1,3}$/,
    reason:
      "The demo router's LAN (src/api/connection/demo/state.ts), also used by the website demos and tests built on demo data.",
  },
  {
    kind: 'ip',
    value: /^192\.168\.3\.\d{1,3}$/,
    reason: 'The guest network the app proposes: freeGuestAddress (src/api/services/guest.ts) starts at x = 3.',
  },
  {
    kind: 'ip',
    value: /^192\.168\.4\.20$/,
    file: /^src\/api\/services\/guest\.test\.ts$/,
    reason: 'A /22 over x = 4..7, so freeGuestAddress has to skip to 8.',
  },
  {
    kind: 'path',
    value: /^\/home\/pptruser$/,
    file: /^scripts\/luci-screenshots\.sh$/,
    reason: 'The user inside the puppeteer Docker image, not a person.',
  },
  {
    kind: 'email',
    value: /^noreply@anthropic\.com$/,
    reason: 'The commit attribution trailer quoted in plans and specs.',
  },
  {
    kind: 'email',
    value: /^tsix2019@gmail\.com$/,
    file: /^openwrt\/(routelinkd\/Makefile|luci-app-routelink\/)/,
    reason: "The packages' published maintainer address (PKG_MAINTAINER, the LuCI about page).",
  },
  {
    kind: 'email',
    value: /@(openssh\.com|libssh\.org)$/,
    file: /^scripts\/ci\/selftest-ssh\.py$/,
    reason: 'SSH algorithm names, not addresses.',
  },
  {
    kind: 'email',
    value: /./,
    file: /^test\/fixtures\/openwrt-[\d.]+\/file\.exec\./,
    reason:
      'Recorded from the official OpenWrt images in Docker: upstream authors in the kernel banner and package metadata.',
  },
];

/** Binary or generated files nobody writes addresses into by hand. */
const SKIP =
  /\.(png|jpe?g|gif|webp|ico|icns|ttf|otf|woff2?)$|(^|\/)(package-lock\.json|yarn\.lock|bun\.lockb?|pnpm-lock\.yaml)$|\.generated\.ts$/i;

const MAC = /\b[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}\b/gi;
const IP = /\b192\.168\.(\d{1,3})\.\d{1,3}\b/g;
const PATH = /(?:\b[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)|\/Users\/)[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+(?=\/)/g;
const EMAIL = /\b[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+)\b/g;
/** Reserved for examples and tests (RFC 2606 / 6761), and `user@1.2.3.4` ssh targets. */
const SAFE_DOMAIN = /(^|\.)example(\.(com|net|org))?$|(^|\.)(test|invalid|local|localhost)$|^[\d.]+$/i;
/** Subnets OpenWrt and most home routers ship with. */
const COMMON_SUBNETS = new Set(['0', '1', '10']);

/**
 * Obviously made up: two or fewer distinct bytes, 00:00:…, 00:11:22:…, a vendor prefix followed by a counter
 * (…:00:xx:xx) or by a run with an even step (…:10:20:30, …:12:34:56).
 */
function madeUpMac(b: number[]): boolean {
  if (new Set(b).size <= 2) return true;
  if (b[0] === 0 && b[1] === 0) return true;
  if (b[0] === 0 && b[1] === 0x11 && b[2] === 0x22) return true;
  if (b[3] === 0) return true;
  const step = b[4] - b[3];
  return step !== 0 && b[5] - b[4] === step;
}

/** Globally unique unicast (the low two bits of the first byte clear) and not made up. */
function realMac(text: string): boolean {
  const b = text.split(/[:-]/).map((h) => parseInt(h, 16));
  return (b[0] & 3) === 0 && !madeUpMac(b);
}

function hitsIn(line: string): Hit[] {
  const hits: Hit[] = [];
  for (const m of line.matchAll(MAC)) if (realMac(m[0])) hits.push({ kind: 'mac', value: m[0] });
  for (const m of line.matchAll(IP)) if (!COMMON_SUBNETS.has(m[1])) hits.push({ kind: 'ip', value: m[0] });
  for (const m of line.matchAll(PATH)) hits.push({ kind: 'path', value: m[0] });
  for (const m of line.matchAll(EMAIL)) if (!SAFE_DOMAIN.test(m[1])) hits.push({ kind: 'email', value: m[0] });
  return hits;
}

const ROOT = path.resolve(__dirname, '..');

function trackedTextFiles(): { file: string; text: string }[] {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8')
    .split('\0')
    .filter((f) => f && !SKIP.test(f));
  return files.flatMap((file) => {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) return []; // deleted in the working tree, not yet staged
    const buf = fs.readFileSync(full);
    return buf.includes(0) ? [] : [{ file, text: buf.toString('utf8') }];
  });
}

function scan() {
  const used = new Set<Allowed>();
  const found: string[] = [];
  for (const { file, text } of trackedTextFiles()) {
    text.split(/\r?\n/).forEach((line, i) => {
      for (const hit of hitsIn(line)) {
        const allowed = ALLOWED.find(
          (a) => a.kind === hit.kind && a.value.test(hit.value) && (!a.file || a.file.test(file)),
        );
        if (allowed) used.add(allowed);
        else found.push(`${file}:${i + 1} ${hit.kind} ${hit.value}`);
      }
    });
  }
  return { found, unused: ALLOWED.filter((a) => !used.has(a)).map((a) => a.reason) };
}

// Samples are put together at run time so that this file does not trip its own scan.
const mac = (...bytes: string[]) => bytes.join(':');
const ip = (...parts: number[]) => parts.join('.');

describe('hygiene heuristics', () => {
  it('flags a vendor MAC with a random-looking tail, not placeholders or local addresses', () => {
    const real = mac('3c', '22', 'fb', '5a', '91', 'c7');
    expect(hitsIn(`sta ${real} joined`)).toEqual([{ kind: 'mac', value: real }]);
    expect(hitsIn(mac('3c', '22', 'fb', '5a', '91', 'c7').toUpperCase().replace(/:/g, '-'))).toHaveLength(1);
    for (const fake of [
      mac('00', '00', '00', '00', '00', '0a'),
      mac('00', '11', '22', '33', '44', '55'),
      mac('94', '83', 'c4', '00', '01', '12'),
      mac('3c', '2e', 'f9', '10', '20', '30'),
      mac('00', '1a', '11', '12', '34', '56'),
      mac('02', '5a', '91', 'c7', '3e', '11'), // locally administered
      mac('da', 'a1', '19', 'aa', 'bb', 'cc'), // locally administered
      mac('ff', 'ff', 'ff', 'ff', 'ff', 'ff'),
    ]) {
      expect(hitsIn(fake)).toEqual([]);
    }
  });

  it('flags uncommon home subnets only', () => {
    expect(hitsIn(`via ${ip(192, 168, 31, 1)}`)).toEqual([{ kind: 'ip', value: ip(192, 168, 31, 1) }]);
    for (const x of [0, 1, 10]) expect(hitsIn(ip(192, 168, x, 20))).toEqual([]);
    expect(hitsIn(ip(10, 0, 2, 2))).toEqual([]);
    expect(hitsIn(ip(172, 16, 5, 1))).toEqual([]);
  });

  it('flags personal home directories', () => {
    for (const p of [
      'C:' + '\\Users\\' + 'alice\\x',
      'C:' + '\\\\Users\\\\' + 'alice',
      '/' + 'Users/alice/x',
      '/' + 'home/alice/x',
    ]) {
      expect(hitsIn(p)).toHaveLength(1);
    }
    expect(hitsIn('/' + 'home/alice')).toEqual([]); // no trailing slash: a URL path more likely than a directory
    expect(hitsIn('C:' + '\\Users\\' + '<you>')).toEqual([]);
  });

  it('flags e-mail addresses outside the reserved domains', () => {
    const personal = 'alice' + '@' + 'mail.org';
    expect(hitsIn(`by ${personal}`)).toEqual([{ kind: 'email', value: personal }]);
    for (const ok of [
      'me@example.com',
      'a@b.example',
      'x@host.test',
      'y@z.invalid',
      'n@printer.local',
      'root@127.0.0.1',
    ]) {
      expect(hitsIn(ok)).toEqual([]);
    }
  });
});

describe('tracked files', () => {
  const result = scan();

  it('hold no real MACs, home subnets, personal paths or e-mail addresses', () => {
    expect(result.found).toEqual([]);
  });

  it('use every allowlist entry (drop the ones that no longer match)', () => {
    expect(result.unused).toEqual([]);
  });
});
