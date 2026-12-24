import { changedFiles, collapseDiff, diffBackups, diffLines, maskSecret } from './backup-diff';

const files = (o: Record<string, string>) => new Map(Object.entries(o));

describe('backup diff', () => {
  it('finds changed lines, removed first within a change', () => {
    expect(diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e'])).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'del', text: 'b' },
      { kind: 'add', text: 'x' },
      { kind: 'same', text: 'c' },
      { kind: 'same', text: 'd' },
      { kind: 'add', text: 'e' },
    ]);
    expect(diffLines([], ['a'])).toEqual([{ kind: 'add', text: 'a' }]);
    expect(diffLines(['a'], [])).toEqual([{ kind: 'del', text: 'a' }]);
    expect(diffLines(['a', 'b'], ['a', 'b'])).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: 'b' },
    ]);
  });

  it('keeps the longest common lines when sections move', () => {
    const before = ['config a', 'x', 'config b', 'y', 'config c', 'z'];
    const after = ['config a', 'x', 'config c', 'z', 'config b', 'y'];
    const d = diffLines(before, after);
    expect(d.filter((l) => l.kind === 'same')).toHaveLength(4);
    expect(d.filter((l) => l.kind === 'del')).toHaveLength(2);
    expect(d.filter((l) => l.kind === 'add')).toHaveLength(2);
  });

  it('compares backups file by file, configs first', () => {
    const before = files({
      'etc/config/wireless': "config wifi-device 'radio0'\n\toption channel '6'\n",
      'etc/config/network': 'same\n',
      'etc/config/old': 'x\n',
      'etc/crontabs/root': '0 4 * * * reboot\n',
    });
    const after = files({
      'etc/config/wireless': "config wifi-device 'radio0'\n\toption channel '11'\n\n",
      'etc/config/network': 'same\n',
      'etc/config/firewall': 'y\n',
      'etc/crontabs/root': '0 4 * * * reboot\r\n',
    });
    const diff = diffBackups(before, after);
    expect(diff.map((f) => [f.name, f.status, f.added, f.removed])).toEqual([
      ['firewall', 'added', 1, 0],
      ['network', 'same', 0, 0],
      ['old', 'removed', 0, 1],
      ['wireless', 'changed', 1, 1],
      ['etc/crontabs/root', 'same', 0, 0],
    ]);
    expect(changedFiles(diff).map((f) => f.name)).toEqual(['firewall', 'old', 'wireless']);
  });

  it('collapses unchanged runs but keeps the section header', () => {
    const before = ["config interface 'lan'", ...Array.from({ length: 10 }, (_, i) => `\toption o${i} '1'`)];
    const after = [...before];
    after[9] = "\toption o8 '2'";
    const rows = collapseDiff(diffLines(before, after), 1);
    expect(rows).toEqual([
      { kind: 'same', text: "config interface 'lan'" },
      { kind: 'skip', count: 7 },
      { kind: 'same', text: "\toption o7 '1'" },
      { kind: 'del', text: "\toption o8 '1'" },
      { kind: 'add', text: "\toption o8 '2'" },
      { kind: 'same', text: "\toption o9 '1'" },
    ]);
  });

  it('hides password-like values', () => {
    expect(maskSecret("\toption key 'hunter22'")).toBe("\toption key '••••••'");
    expect(maskSecret("\toption private_key 'abc='")).toBe("\toption private_key '••••••'");
    expect(maskSecret("\tlist preshared_key 'abc'")).toBe("\tlist preshared_key '••••••'");
    expect(maskSecret("\toption ssid 'Home'")).toBe("\toption ssid 'Home'");
  });
});
