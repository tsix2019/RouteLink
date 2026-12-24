import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

import type { UciSection } from './uci';

/**
 * Reading and writing configuration backups (`sysupgrade --create-backup`: a gzipped tar of /etc/config and
 * the files listed in /etc/sysupgrade.conf) in JavaScript, so the phone can compare backups without the router.
 * Only what busybox and GNU tar write is handled: ustar headers, GNU long names ('L') and pax paths ('x').
 */

export interface ArchiveFile {
  /** Without a leading "./" or "/", e.g. "etc/config/network". */
  path: string;
  data: Uint8Array;
}

const BLOCK = 512;

const text = (b: Uint8Array, from: number, len: number) => {
  let end = from;
  while (end < from + len && b[end] !== 0) end++;
  return strFromU8(b.subarray(from, end));
};

const octal = (b: Uint8Array, from: number, len: number) => parseInt(text(b, from, len).trim() || '0', 8) || 0;

const cleanPath = (p: string) => p.replace(/^(\.\/|\/)+/, '');

/** The regular files in a tar archive. Directories, links and device nodes are skipped. */
export function untar(tar: Uint8Array): ArchiveFile[] {
  const files: ArchiveFile[] = [];
  let longName: string | null = null;
  for (let at = 0; at + BLOCK <= tar.length; ) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((x) => x === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    const body = tar.subarray(at + BLOCK, at + BLOCK + size);
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'L') {
      longName = text(body, 0, body.length);
      continue;
    }
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(strFromU8(body));
      if (m) longName = m[1];
      continue;
    }
    const prefix = text(header, 257, 6).startsWith('ustar') ? text(header, 345, 155) : '';
    const name = longName ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100));
    longName = null;
    if (type === '0' || type === '\0' || type === '7') files.push({ path: cleanPath(name), data: body.slice() });
  }
  return files;
}

function writeField(h: Uint8Array, from: number, len: number, value: string) {
  h.set(strToU8(value).subarray(0, len), from);
}

const octalField = (n: number, len: number) => n.toString(8).padStart(len - 1, '0');

/** A ustar archive of `files` (for the demo router and tests). Paths up to 100 bytes. */
export function tar(files: ArchiveFile[], mtimeSec = 0): Uint8Array {
  const size = files.reduce((n, f) => n + BLOCK + Math.ceil(f.data.length / BLOCK) * BLOCK, 0) + 2 * BLOCK;
  const out = new Uint8Array(size);
  let at = 0;
  for (const f of files) {
    const h = out.subarray(at, at + BLOCK);
    writeField(h, 0, 100, f.path);
    writeField(h, 100, 8, octalField(0o644, 8));
    writeField(h, 108, 8, octalField(0, 8));
    writeField(h, 116, 8, octalField(0, 8));
    writeField(h, 124, 12, octalField(f.data.length, 12));
    writeField(h, 136, 12, octalField(mtimeSec, 12));
    h.fill(0x20, 148, 156);
    h[156] = 0x30;
    writeField(h, 257, 6, 'ustar');
    writeField(h, 263, 2, '00');
    writeField(h, 265, 32, 'root');
    writeField(h, 297, 32, 'root');
    const sum = h.reduce((n, x) => n + x, 0);
    writeField(h, 148, 8, `${octalField(sum, 7)}\0`);
    out.set(f.data, at + BLOCK);
    at += BLOCK + Math.ceil(f.data.length / BLOCK) * BLOCK;
  }
  return out;
}

/** The text files of a backup by path; throws on anything that is not a gzipped tar. */
export function readBackup(gz: Uint8Array): Map<string, string> {
  const files = untar(gunzipSync(gz));
  return new Map(files.map((f) => [f.path, strFromU8(f.data)]));
}

export const makeBackup = (files: Record<string, string>, mtimeSec = 0): Uint8Array =>
  gzipSync(
    tar(
      Object.entries(files).map(([path, content]) => ({ path, data: strToU8(content) })),
      mtimeSec,
    ),
    { mtime: mtimeSec * 1000 },
  );

const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

/** One config as `uci export` writes it (and as it is stored under /etc/config). */
export function serializeUci(sections: Record<string, UciSection>): string {
  const ordered = Object.values(sections).sort((a, b) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));
  const blocks = ordered.map((s) => {
    const head = s['.anonymous'] ? `config ${s['.type']}` : `config ${s['.type']} ${quote(s['.name'])}`;
    const lines = [head];
    for (const [key, value] of Object.entries(s)) {
      if (key.startsWith('.') || value === undefined) continue;
      if (Array.isArray(value)) for (const v of value) lines.push(`\tlist ${key} ${quote(String(v))}`);
      else lines.push(`\toption ${key} ${quote(String(value))}`);
    }
    return lines.join('\n');
  });
  return blocks.length ? `\n${blocks.join('\n\n')}\n\n` : '';
}
