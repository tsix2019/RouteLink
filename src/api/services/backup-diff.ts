/**
 * Comparing two configuration backups file by file (uci configs first). The diff is line based, which for uci's
 * one-option-per-line format reads like a change list, and it keeps the section headers as context.
 */

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

export type FileStatus = 'added' | 'removed' | 'changed' | 'same';

export interface FileDiff {
  path: string;
  /** "network" for etc/config/network, otherwise the path. */
  name: string;
  isConfig: boolean;
  status: FileStatus;
  added: number;
  removed: number;
  lines: DiffLine[];
}

const CONFIG = 'etc/config/';

const linesOf = (s: string | undefined) => {
  if (s === undefined) return [];
  const lines = s.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
};

/** Longest-common-subsequence diff, after trimming the common start and end (most of a config file). */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endA = before.length;
  let endB = after.length;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--;
    endB--;
  }
  const a = before.slice(start, endA);
  const b = after.slice(start, endB);
  const n = a.length;
  const m = b.length;
  // lcs[i][j]: length of the LCS of a[i..] and b[j..], flattened.
  const lcs = new Int32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * (m + 1) + j] =
        a[i] === b[j] ? lcs[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(lcs[(i + 1) * (m + 1) + j], lcs[i * (m + 1) + j + 1]);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      middle.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i * (m + 1) + j + 1] >= lcs[(i + 1) * (m + 1) + j])) {
      middle.push({ kind: 'add', text: b[j++] });
    } else {
      middle.push({ kind: 'del', text: a[i++] });
    }
  }
  // Within a change, removed lines first: reads as "was … now …".
  for (let k = 0; k < middle.length; k++) {
    if (middle[k].kind === 'same') continue;
    let e = k;
    while (e < middle.length && middle[e].kind !== 'same') e++;
    const run = middle.slice(k, e);
    middle.splice(k, run.length, ...run.filter((l) => l.kind === 'del'), ...run.filter((l) => l.kind === 'add'));
    k = e;
  }
  return [
    ...before.slice(0, start).map((text) => ({ kind: 'same' as const, text })),
    ...middle,
    ...before.slice(endA).map((text) => ({ kind: 'same' as const, text })),
  ];
}

/** Every file in either backup, configs first then by name; unchanged files are kept with status "same". */
export function diffBackups(before: Map<string, string>, after: Map<string, string>): FileDiff[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])];
  return paths
    .map((path): FileDiff => {
      const a = before.get(path);
      const b = after.get(path);
      const lines = diffLines(linesOf(a), linesOf(b));
      const added = lines.filter((l) => l.kind === 'add').length;
      const removed = lines.filter((l) => l.kind === 'del').length;
      const isConfig = path.startsWith(CONFIG);
      const status: FileStatus =
        a === undefined ? 'added' : b === undefined ? 'removed' : added || removed ? 'changed' : 'same';
      return { path, name: isConfig ? path.slice(CONFIG.length) : path, isConfig, status, added, removed, lines };
    })
    .sort((x, y) => Number(y.isConfig) - Number(x.isConfig) || x.name.localeCompare(y.name));
}

export type DiffRow = DiffLine | { kind: 'skip'; count: number };

/**
 * The changed lines with `context` lines around them; longer unchanged runs collapse into one "skip" row.
 * The nearest `config …` header above a change is always kept so it is clear which section changed.
 */
export function collapseDiff(lines: DiffLine[], context = 2): DiffRow[] {
  const keep = lines.map((l) => l.kind !== 'same');
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
    for (let k = i; k >= 0; k--) {
      if (/^config\s/.test(lines[k].text)) {
        keep[k] = true;
        break;
      }
    }
  });
  const rows: DiffRow[] = [];
  lines.forEach((l, i) => {
    if (keep[i]) rows.push(l);
    else {
      const last = rows[rows.length - 1];
      if (last?.kind === 'skip') last.count++;
      else rows.push({ kind: 'skip', count: 1 });
    }
  });
  return rows;
}

const SECRET = /^(\s*(?:option|list)\s+)(\S*(?:key|password|passwd|psk|secret|token)\S*)(\s+)(.*)$/i;

/** Hides the value of password-like options (Wi-Fi keys, VPN private keys) for display. */
export const maskSecret = (line: string): string => line.replace(SECRET, (_m, a, k, s) => `${a}${k}${s}'••••••'`);

/** Changed files in order, then how many are unchanged. */
export const changedFiles = (diff: FileDiff[]) => diff.filter((f) => f.status !== 'same');
