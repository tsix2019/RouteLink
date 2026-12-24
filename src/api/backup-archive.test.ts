import { gzipSync, strToU8 } from 'fflate';

import { createDemoState } from './connection/demo/state';
import { demoBackup } from './connection/demo/maintenance';
import { makeBackup, readBackup, serializeUci, tar, untar } from './backup-archive';

describe('backup archives', () => {
  it('reads back what it writes', () => {
    const gz = makeBackup({ 'etc/config/system': "config system\n\toption hostname 'x'\n", 'etc/passwd': 'root:x:0:0' });
    expect(gz[0]).toBe(0x1f);
    const files = readBackup(gz);
    expect([...files.keys()]).toEqual(['etc/config/system', 'etc/passwd']);
    expect(files.get('etc/config/system')).toContain("hostname 'x'");
  });

  it('skips directories, strips "./" and follows GNU long names', () => {
    const long = `etc/${'very-long-directory/'.repeat(6)}file`;
    const dir = tar([{ path: './etc/', data: new Uint8Array() }]);
    dir[156] = 0x35; // '5': directory
    const longHeader = tar([{ path: '././@LongLink', data: strToU8(`${long}\0`) }]);
    longHeader[156] = 0x4c; // 'L'
    const body = tar([{ path: 'truncated', data: strToU8('hello') }]);
    const strip = (t: Uint8Array) => t.subarray(0, t.length - 1024);
    const joined = new Uint8Array([...strip(dir), ...strip(longHeader), ...body]);
    expect(untar(joined)).toEqual([{ path: long, data: strToU8('hello') }]);
  });

  it('rejects what is not gzip', () => {
    expect(() => readBackup(strToU8('<html>'))).toThrow();
    expect(readBackup(gzipSync(new Uint8Array(1024))).size).toBe(0);
  });

  it('writes uci configs the way uci export does', () => {
    expect(
      serializeUci({
        lan: { '.name': 'lan', '.type': 'interface', '.index': 1, proto: 'static', ipaddr: "it's" },
        cfg1: { '.name': 'cfg1', '.type': 'device', '.anonymous': true, '.index': 0, ports: ['eth1', 'eth2'] },
      }),
    ).toBe(
      "\nconfig device\n\tlist ports 'eth1'\n\tlist ports 'eth2'\n\nconfig interface 'lan'\n\toption proto 'static'\n\toption ipaddr 'it'\\''s'\n\n",
    );
  });

  it('gives the demo router a backup of its current configuration', () => {
    const s = createDemoState(2026, 0);
    s.uci.system.cfg01e48a.hostname = 'Changed';
    const files = readBackup(demoBackup(s, 0));
    expect(files.get('etc/config/system')).toContain("option hostname 'Changed'");
    expect(files.has('etc/config/network')).toBe(true);
    expect(files.has('etc/crontabs/root')).toBe(true);
  });
});
