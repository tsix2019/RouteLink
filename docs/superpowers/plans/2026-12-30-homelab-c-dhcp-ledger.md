# DHCP 台账（借鉴 homelab-os · 子项目 C）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 设计文档：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"设计"），本计划覆盖 §C，以及 §0（总体）、§测试 中和 C 相关的部分。

**Goal:** 每个开了 DHCP 的 LAN 接口有一本"地址台账"：地址池使用率、每个已知地址的来源、静态分配的冲突和提示；设备详情里"设置静态 IP"保存前用同一套规则检查，有冲突要再确认一次。

**Architecture:** 新服务 `src/api/services/dhcp-ledger.ts` 一次 `batch` 读 `uci dhcp`、`uci network`、`luci-rpc getDHCPLeases`、`luci-rpc getHostHints` 和 `ip -4 neigh show`，交给纯函数 `buildLedger()`；`checkStaticIp()` 复用同一个内部规则函数。React Query hook `useDhcpLedger` 给两处界面用：LAN 接口页的"地址分配"一行和新页面 `network/ledger/[iface]`，以及从设备详情拆出来的 `StaticIpPrompt`。只读；写入照旧走 `staticIpChanges` + safe apply。

**Tech Stack:** TypeScript、Expo Router（SDK 57）、TanStack React Query、jest-expo + @testing-library/react-native、i18next。

## Global Constraints

- 分层照旧：界面（`src/app`、`src/features/*`、`src/ui`）→ hooks（`src/hooks`）→ `src/api/services/*` → 协议 → `RouterConnection`；界面不直接调 ubus，服务不碰界面。
- 设计 §0："只借思路和阈值，不搬代码"；"每项都要有演示模式实现（`src/api/connection/demo/`）和中英文字符串"。
- 设计 §0：每个子项目单独计划、单独 PR。本子项目只改 App，不依赖插件。从 `main` 切新分支 `claude/dhcp-ledger` 做；**做完不推送、不开 PR**，等用户说了再推。
- 设计 §测试："所有解析和判断写成纯函数，jest 覆盖……台账冲突"；"演示连接的契约测试（`demo/*.contract.test.ts`）覆盖新增调用"；"所有新字符串同时进 `en` 和 `zh-CN`，`i18n.test.ts` 把关"；"每个 PR 过 `scripts/verify.sh`"。
- 代码和代码注释用英文；计划和设计用中文。中文界面文案用「」引号，英文用 “ ”。
- 测试里只用虚构数据：IPv4 用 `192.168.1.x`、`192.168.10.x`、`10.9.0.x`（演示路由器本身是 `192.168.8.x`，只在演示测试里出现），MAC 用本地管理地址 `02:00:00:00:00:xx`；不要写真实路由器的地址、MAC、密码。
- 不碰 Docker 测试路由器（本计划不需要）。
- 大的临时文件和缓存放 E 盘：开工前执行 `mkdir -p E:/tmp/routelink-dhcp-ledger && export TMP=E:/tmp/routelink-dhcp-ledger TEMP=E:/tmp/routelink-dhcp-ledger TMPDIR=E:/tmp/routelink-dhcp-ledger`；下文的 `npx jest <file>` 都按 `npx jest --cacheDirectory=E:/tmp/routelink-dhcp-ledger/jest <file>` 执行；全部做完删掉 `E:/tmp/routelink-dhcp-ledger`。
- Expo / RN API 以 `https://docs.expo.dev/versions/v57.0.0/` 为准；本计划不新增依赖。
- lint 是 `--max-warnings 0`：没用到的 import 要删干净。

---

## 0. 和设计不同的决定

1. **邻居表用 `ip -4 neigh show`**（`getClients` 已经在用，经 `file exec /sbin/ip`），`getHostHints` 只用来补主机名。原因：`getHostHints` 的 `ipaddrs` 混了租约、ARP、`/etc/ethers`，分不出"只在邻居表里"。邻居表读不到（权限、命令失败）时 `neighborsChecked: false`，台账页顶部提示"没有租约、直接使用的地址不会列出"。`FAILED`、`INCOMPLETE` 状态的邻居不算占用。
2. **多一种冲突 `static-reserved`**：静态 IP 是网段的网络地址、广播地址或路由器自己在该接口上的地址。设计没列，但这和"不在子网内"一样一定用不了。
3. **`checkStaticIp` 只返回 `danger`**：静态 IP 落在动态地址池内只是提示（dnsmasq 不会把已保留的地址再租给别人），设置静态 IP 时不拦。
4. **不属于任何 DHCP 网段的静态分配**放在 `Ledger.unplaced`，每个池的台账页都显示；落在某个网段内的才归到那个池的 `issues`。
5. **一个 `host` 节可以列多个 MAC**（同一台设备的几块网卡，dnsmasq 支持）：算同一个分配，彼此不算重复、不算占用。
6. **`dynamicdhcp '0'` 的池**只发静态地址：不算使用率（`usage` 为 `undefined`，界面显示"—"和"只分配静态地址"），也不报"在动态地址池内"。
7. **地址池范围**照 OpenWrt 的 `ipcalc.sh`：起始 = 网络地址 + `start`，结束不超过广播地址 − 1；`start`、`limit` 缺省 100、150，和 `parseLanWan` 一致。`ignore '1'` 的 `dhcp` 节跳过。
8. **租约有效**：`expires` 为数字且 > 0，或为 `false`（不过期，LuCI 显示"unlimited"）；≤ 0 是已过期，丢掉。使用率 = 池内有效租约中，不是本 MAC 静态分配的那些地址个数 / 池大小。
9. **演示数据不改**。现有演示路由器已经覆盖台账的每个数据源：一个 LAN 池（`.100`～`.249`）、NAS 的静态分配在池内（提示）、13 台在线设备的租约和邻居表。再加一条冲突的静态分配会多出一台设备，打破契约测试里"15 台设备"的断言和别的页面。
10. **路由** `network/ledger/[iface].tsx`：`network/[iface].tsx` 已经是文件，不能再有子路由。

## 1. 数据结构（任务 1 定义，后面任务都用）

```ts
export type LedgerSource = 'static' | 'lease' | 'neighbor';
export interface LedgerEntry { ip; mac; hostname?; sources: LedgerSource[]; leaseSec?: number | null; hostSection?; inPool: boolean }
export type LedgerIssueKind = 'static-taken' | 'static-duplicate' | 'static-outside' | 'static-reserved' | 'static-in-pool';
export interface LedgerIssue { kind; level: 'danger' | 'info'; ip; mac; others: string[]; via?: 'lease' | 'neighbor' }
export interface StaticAssignment { section; macs: string[]; ip; name? }
export interface LedgerPool { iface; section; routerIp; prefix; subnet; first; last; size; leasetime; dynamic; used; usage?; entries; issues }
export interface Ledger { pools: LedgerPool[]; unplaced: LedgerIssue[]; neighborsChecked: boolean; statics: StaticAssignment[] }
export function buildLedger(input: LedgerInputs): Ledger;
export function checkStaticIp(ledger: Ledger, ip: string, mac: string): LedgerIssue | null;
export async function getDhcpLedger(conn: RouterConnection): Promise<Ledger>;
```

MAC 一律是 `normalizeMac` 的大写冒号形式。

## 2. 文件

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `src/api/services/interfaces-config.ts` | 改 | 把私有的 `address()` 改名导出为 `sectionIpv4()` |
| `src/api/services/dhcp-ledger.ts` | 新建 | 读取 + `buildLedger` + `checkStaticIp` |
| `src/api/services/dhcp-ledger.test.ts` | 新建 | 纯函数和读取的单元测试 |
| `src/api/connection/demo/contract.test.ts` | 改 | 演示路由器上的台账 |
| `src/hooks/router-queries.ts` | 改 | `useDhcpLedger(enabled)` |
| `src/features/devices/useDeviceActions.ts` | 改 | 设备操作后也刷新台账 |
| `src/i18n/locales/{en,zh-CN}/network.json` | 改 | `ledger.*` |
| `src/i18n/locales/{en,zh-CN}/devices.json` | 改 | `staticConflict.*` |
| `src/features/dhcp-ledger/text.ts` | 新建 | 问题说明句、地址来源文字 |
| `src/features/dhcp-ledger/text.test.ts` | 新建 | 文案测试 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface].tsx` | 新建 | 台账页 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx` | 改 | "地址分配"一行 |
| `src/features/devices/StaticIpPrompt.tsx` | 新建 | 静态 IP 输入框 + 冲突再确认 |
| `src/features/devices/DeviceDetail.tsx` | 改 | 用 `StaticIpPrompt` 替换原来的输入框 |
| `src/features/dhcp-ledger/screens.test.tsx` | 新建 | 三处界面在演示模式下的测试 |

---

### Task 1: 台账服务（解析、规则、读取）

**Files:**
- Modify: `src/api/services/interfaces-config.ts`（`function address(` 及其两处调用）
- Create: `src/api/services/dhcp-ledger.ts`
- Test: `src/api/services/dhcp-ledger.test.ts`

**Interfaces:**
- Consumes: `parseNeighbors(stdout): Neighbor[]`、`type Neighbor`（`src/api/services/clients.ts`）；`normalizeMac`（`@/utils/mac`）；`intToIp`、`ipToInt`、`isIPv4`（`@/utils/net`）；`FixtureConnection`、`ok`、`fail`（`test/fixture-connection.ts`）。
- Produces: `sectionIpv4(s: UciSection): { ipaddr: string; prefix: number; style: LanConfig['style'] } | undefined`（从 `interfaces-config.ts` 导出）；`dhcp-ledger.ts` 导出 `LedgerSource`、`LedgerEntry`、`LedgerIssueKind`、`LedgerIssue`、`StaticAssignment`、`LedgerPool`、`Ledger`、`RawLease`、`LedgerInputs`、`buildLedger`、`checkStaticIp`、`getDhcpLedger`（类型见 §1，完整定义见下面的代码）。

- [ ] **Step 1: 写失败的测试**

新建 `src/api/services/dhcp-ledger.test.ts`：

```ts
import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UciSection } from '../uci';
import { buildLedger, checkStaticIp, getDhcpLedger, type LedgerInputs } from './dhcp-ledger';

const sec = (name: string, type: string, values: Record<string, string | string[]>): UciSection => ({
  '.name': name,
  '.type': type,
  ...values,
});
const mac = (n: number) => `02:00:00:00:00:${n.toString(16).toUpperCase().padStart(2, '0')}`;
const [M1, M2, M3, M4, M5, M6] = [1, 2, 3, 4, 5, 6].map(mac);

const network: Record<string, UciSection> = {
  lan: sec('lan', 'interface', { proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' }),
  guest: sec('guest', 'interface', { proto: 'static', ipaddr: ['192.168.10.1/24'] }),
  wan: sec('wan', 'interface', { proto: 'dhcp' }),
};
const lanPool = (extra: Record<string, string> = {}) =>
  sec('lan', 'dhcp', { interface: 'lan', start: '100', limit: '50', leasetime: '12h', ...extra });
const wanPool = sec('wan', 'dhcp', { interface: 'wan', ignore: '1' });
const host = (name: string, macs: string | string[], ip: string) => sec(`cfg_${name}`, 'host', { name, mac: macs, ip });
const lease = (m: string, ip: string, expires: number | boolean = 3600, hostname?: string) => ({
  macaddr: m.toLowerCase(),
  ipaddr: ip,
  expires,
  hostname,
});
const neigh = (ip: string, m: string, state = 'REACHABLE') => ({ ip, mac: m.toLowerCase(), dev: 'br-lan', state });

/** A LAN pool of 192.168.1.100–149 plus the given host sections, unless `dhcp` is given whole. */
function build(p: Partial<LedgerInputs> & { hosts?: UciSection[] } = {}) {
  const { hosts = [], ...rest } = p;
  return buildLedger({
    network,
    dhcp: Object.fromEntries([lanPool(), wanPool, ...hosts].map((s) => [s['.name'], s])),
    leases: [],
    hints: {},
    neighbors: [],
    ...rest,
  });
}

describe('buildLedger: pools', () => {
  it('one pool per LAN with DHCP; the WAN (ignore) and interfaces without an address are skipped', () => {
    const l = build({
      dhcp: {
        lan: lanPool(),
        wan: wanPool,
        guest: sec('guest', 'dhcp', { interface: 'guest', start: '10', limit: '300' }),
        vpn: sec('vpn', 'dhcp', { interface: 'wg0' }),
      },
    });
    expect(l.pools.map((p) => [p.iface, p.section, p.routerIp, p.subnet, p.first, p.last, p.size, p.leasetime])).toEqual([
      ['lan', 'lan', '192.168.1.1', '192.168.1.0/24', '192.168.1.100', '192.168.1.149', 50, '12h'],
      // The range stops below the broadcast address, as OpenWrt's ipcalc.sh does.
      ['guest', 'guest', '192.168.10.1', '192.168.10.0/24', '192.168.10.10', '192.168.10.254', 245, '12h'],
    ]);
  });

  it('uses the defaults of start 100 and limit 150', () => {
    const l = build({ dhcp: { lan: sec('lan', 'dhcp', { interface: 'lan' }) } });
    expect(l.pools[0]).toMatchObject({ first: '192.168.1.100', last: '192.168.1.249', size: 150, dynamic: true });
  });

  it('usage counts active dynamic leases inside the range', () => {
    const l = build({
      hosts: [host('nas', M5, '192.168.1.120')],
      leases: [
        lease(M1, '192.168.1.100'),
        lease(M2, '192.168.1.101', false), // no expiry
        lease(M3, '192.168.1.102', 0), // expired
        lease(M4, '192.168.1.20'), // outside the range
        lease(M5, '192.168.1.120'), // the NAS's own reservation
      ],
    });
    expect(l.pools[0]).toMatchObject({ used: 2, usage: 0.04 });
  });

  it('a static-only pool (dynamicdhcp 0) has no usage and no in-range notes', () => {
    const l = build({ dhcp: { lan: lanPool({ dynamicdhcp: '0' }), nas: host('nas', M1, '192.168.1.120') } });
    expect(l.pools[0].dynamic).toBe(false);
    expect(l.pools[0].usage).toBeUndefined();
    expect(l.pools[0].issues).toEqual([]);
  });
});

describe('buildLedger: addresses', () => {
  it('merges static, lease and neighbour sightings of one address and MAC, sorted by address', () => {
    const l = build({
      hosts: [host('NAS', M1, '192.168.1.10')],
      leases: [
        lease(M1, '192.168.1.10', 7200, 'nas-box'),
        lease(M2, '192.168.1.100', false, '*'),
        lease(M3, '192.168.1.9', 600, 'printer.lan'),
      ],
      hints: { [M2]: { name: 'phone.lan' }, [M4.toLowerCase()]: { name: 'tv' } },
      neighbors: [
        neigh('192.168.1.10', M1),
        neigh('192.168.1.30', M4),
        neigh('192.168.1.31', M6, 'FAILED'),
        neigh('10.9.0.2', M6),
      ],
    });
    expect(l.pools[0].entries).toEqual([
      { ip: '192.168.1.9', mac: M3, hostname: 'printer', sources: ['lease'], leaseSec: 600, inPool: false },
      {
        ip: '192.168.1.10',
        mac: M1,
        hostname: 'NAS',
        sources: ['static', 'lease', 'neighbor'],
        leaseSec: 7200,
        hostSection: 'cfg_NAS',
        inPool: false,
      },
      { ip: '192.168.1.30', mac: M4, hostname: 'tv', sources: ['neighbor'], inPool: false },
      { ip: '192.168.1.100', mac: M2, hostname: 'phone', sources: ['lease'], leaseSec: null, inPool: true },
    ]);
    expect(l.neighborsChecked).toBe(true);
  });

  it('knows when the neighbour table could not be read', () => {
    expect(build({ neighbors: undefined }).neighborsChecked).toBe(false);
  });
});

describe('buildLedger: conflicts', () => {
  it('a reserved address that another MAC holds with a lease or answers for', () => {
    const l = build({
      hosts: [host('a', M1, '192.168.1.20'), host('b', M2, '192.168.1.21')],
      leases: [lease(M3, '192.168.1.20')],
      neighbors: [neigh('192.168.1.21', M4)],
    });
    expect(l.pools[0].issues).toEqual([
      { kind: 'static-taken', level: 'danger', ip: '192.168.1.20', mac: M1, others: [M3], via: 'lease' },
      { kind: 'static-taken', level: 'danger', ip: '192.168.1.21', mac: M2, others: [M4], via: 'neighbor' },
    ]);
  });

  it('the device’s own lease and neighbour entry, and its other network cards, are no conflict', () => {
    const l = build({
      hosts: [host('pc', [M1, M2], '192.168.1.20')],
      leases: [lease(M1, '192.168.1.20')],
      neighbors: [neigh('192.168.1.20', M2)],
    });
    expect(l.pools[0].issues).toEqual([]);
    expect(l.pools[0].entries.map((e) => [e.mac, e.sources])).toEqual([
      [M1, ['static', 'lease']],
      [M2, ['static', 'neighbor']],
    ]);
  });

  it('two reservations of one address are reported once', () => {
    const l = build({ hosts: [host('a', M1, '192.168.1.20'), host('b', M2, '192.168.1.20')] });
    expect(l.pools[0].issues).toEqual([
      { kind: 'static-duplicate', level: 'danger', ip: '192.168.1.20', mac: M1, others: [M2] },
    ]);
  });

  it('flags network, broadcast and router addresses; reservations outside every DHCP subnet are unplaced', () => {
    const l = build({
      hosts: [
        host('a', M1, '10.9.0.20'),
        host('b', M2, '192.168.1.0'),
        host('c', M3, '192.168.1.255'),
        host('d', M4, '192.168.1.1'),
      ],
    });
    expect(l.unplaced).toEqual([{ kind: 'static-outside', level: 'danger', ip: '10.9.0.20', mac: M1, others: [] }]);
    expect(l.pools[0].issues.map((i) => [i.kind, i.ip])).toEqual([
      ['static-reserved', '192.168.1.0'],
      ['static-reserved', '192.168.1.255'],
      ['static-reserved', '192.168.1.1'],
    ]);
  });

  it('a reservation inside the dynamic range is only a note', () => {
    const l = build({ hosts: [host('a', M1, '192.168.1.120')] });
    expect(l.pools[0].issues).toEqual([
      { kind: 'static-in-pool', level: 'info', ip: '192.168.1.120', mac: M1, others: [] },
    ]);
  });

  it('skips host sections without a usable address or MAC', () => {
    const l = build({
      hosts: [
        sec('cfg_x', 'host', { name: 'x', mac: M1 }),
        sec('cfg_y', 'host', { mac: M2, ip: 'ignore' }),
        sec('cfg_z', 'host', { mac: 'nope', ip: '192.168.1.40' }),
      ],
    });
    expect(l.statics).toEqual([]);
  });
});

describe('checkStaticIp', () => {
  const ledger = () =>
    build({
      hosts: [host('NAS', M1, '192.168.1.10')],
      leases: [lease(M2, '192.168.1.100')],
      neighbors: [neigh('192.168.1.30', M3)],
    });

  it('a free address is fine, and so is the device’s own lease or reservation', () => {
    const l = ledger();
    expect(checkStaticIp(l, '192.168.1.50', M4)).toBeNull();
    expect(checkStaticIp(l, '192.168.1.100', M2.toLowerCase())).toBeNull();
    expect(checkStaticIp(l, ' 192.168.1.10 ', M1)).toBeNull();
    // Inside the dynamic range: dnsmasq won't lease a reserved address to anyone else.
    expect(checkStaticIp(l, '192.168.1.120', M4)).toBeNull();
  });

  it('reports what the ledger rules find for the new address', () => {
    const l = ledger();
    expect(checkStaticIp(l, '192.168.1.100', M4)).toMatchObject({
      kind: 'static-taken',
      via: 'lease',
      mac: M4,
      others: [M2],
    });
    expect(checkStaticIp(l, '192.168.1.30', M4)).toMatchObject({ kind: 'static-taken', via: 'neighbor', others: [M3] });
    expect(checkStaticIp(l, '192.168.1.10', M4)).toMatchObject({ kind: 'static-duplicate', others: [M1] });
    expect(checkStaticIp(l, '10.9.0.5', M4)).toMatchObject({ kind: 'static-outside' });
    expect(checkStaticIp(l, '192.168.1.1', M4)).toMatchObject({ kind: 'static-reserved' });
  });

  it('moving a reservation does not conflict with its old address', () => {
    expect(checkStaticIp(ledger(), '192.168.1.11', M1)).toBeNull();
  });

  it('ignores input that is not an address or MAC', () => {
    expect(checkStaticIp(ledger(), '192.168.1', M4)).toBeNull();
    expect(checkStaticIp(ledger(), '192.168.1.50', 'nope')).toBeNull();
  });
});

describe('getDhcpLedger', () => {
  it('reads pools, leases, host names and the neighbour table in one batch (24.10)', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8').override(
      'luci-rpc.getDHCPLeases',
      ok({ dhcp_leases: [lease(M1, '192.168.1.120', 3600, 'laptop')], dhcp6_leases: [] }),
    );
    const l = await getDhcpLedger(conn);
    expect(conn.calls.map((c) => `${c.object}.${c.method}`)).toEqual([
      'uci.get',
      'uci.get',
      'luci-rpc.getDHCPLeases',
      'luci-rpc.getHostHints',
      'file.exec',
    ]);
    expect(l.pools).toEqual([
      expect.objectContaining({
        iface: 'lan',
        subnet: '192.168.1.0/24',
        first: '192.168.1.100',
        last: '192.168.1.249',
        size: 150,
        used: 1,
      }),
    ]);
    // The fixture's neighbour table: one LAN host, two on the WAN side (left out), one FAILED.
    expect(l.pools[0].entries.map((e) => [e.ip, e.mac, e.sources, e.hostname])).toEqual([
      ['192.168.1.2', '52:55:C0:A8:01:02', ['neighbor'], 'rl-test-37338'],
      ['192.168.1.120', M1, ['lease'], 'laptop'],
    ]);
  });

  it('reads a CIDR-list LAN (25.12) and copes without the neighbour table', async () => {
    const conn = new FixtureConnection('openwrt-25.12.5').override(
      'file.exec.sbin-ip-4-neigh-show',
      fail('PERMISSION_DENIED'),
    );
    const l = await getDhcpLedger(conn);
    expect(l.pools[0]).toMatchObject({ iface: 'lan', subnet: '192.168.1.0/24', size: 150 });
    expect(l.neighborsChecked).toBe(false);
  });

  it('fails when the DHCP config cannot be read', async () => {
    const conn = new FixtureConnection('openwrt-24.10.8').override('uci.get.dhcp', fail('PERMISSION_DENIED'));
    await expect(getDhcpLedger(conn)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest src/api/services/dhcp-ledger.test.ts`
Expected: FAIL，`Cannot find module './dhcp-ledger'`。

- [ ] **Step 3: 导出 `sectionIpv4`**

`src/api/services/interfaces-config.ts` 里把

```ts
/** First IPv4 address of an interface section, whichever way it is written. */
function address(s: UciSection): { ipaddr: string; prefix: number; style: LanConfig['style'] } | undefined {
```

改成

```ts
/** First IPv4 address of a uci interface section, whichever way it is written (ipaddr + netmask or CIDR). */
export function sectionIpv4(s: UciSection): { ipaddr: string; prefix: number; style: LanConfig['style'] } | undefined {
```

同一文件里两处调用 `address(lanSection)` → `sectionIpv4(lanSection)`，`const a = address(w);` → `const a = sectionIpv4(w);`。函数体不变。

- [ ] **Step 4: 写实现**

新建 `src/api/services/dhcp-ledger.ts`：

```ts
import { normalizeMac } from '@/utils/mac';
import { intToIp, ipToInt, isIPv4 } from '@/utils/net';

import type { RouterConnection } from '../connection/types';
import type { UciSection } from '../uci';
import type { UbusResult } from '../ubus/types';
import { parseNeighbors, type Neighbor } from './clients';
import { sectionIpv4 } from './interfaces-config';

export type LedgerSource = 'static' | 'lease' | 'neighbor';

/** One address/MAC pair known on a LAN. */
export interface LedgerEntry {
  ip: string;
  mac: string;
  hostname?: string;
  /** Where the pair was seen, in this order: static assignment, DHCP lease, neighbour table. */
  sources: LedgerSource[];
  /** Seconds left on the lease; null for a lease without expiry; absent without a lease. */
  leaseSec?: number | null;
  /** uci dhcp `host` section of a static assignment. */
  hostSection?: string;
  /** Inside the dynamic range (false in a pool that hands out static addresses only). */
  inPool: boolean;
}

export type LedgerIssueKind =
  /** danger: another MAC holds the reserved address (lease or neighbour table). */
  | 'static-taken'
  /** danger: two static assignments share the address. */
  | 'static-duplicate'
  /** danger: the address is in no LAN subnet with DHCP. */
  | 'static-outside'
  /** danger: the subnet's network or broadcast address, or the router's own. */
  | 'static-reserved'
  /** info: inside the dynamic range; dnsmasq leases it to nobody else. */
  | 'static-in-pool';

export interface LedgerIssue {
  kind: LedgerIssueKind;
  level: 'danger' | 'info';
  ip: string;
  /** MAC of the static assignment the issue is about. */
  mac: string;
  /** The other side: who holds the address (static-taken) or the other assignment's MACs (static-duplicate). */
  others: string[];
  /** static-taken: how the other MAC holds the address. */
  via?: 'lease' | 'neighbor';
}

/** A dhcp `host` section with an address: all its MACs belong to one device. */
export interface StaticAssignment {
  section: string;
  macs: string[];
  ip: string;
  name?: string;
}

export interface LedgerPool {
  /** uci network interface, e.g. "lan". */
  iface: string;
  /** uci dhcp section. */
  section: string;
  routerIp: string;
  prefix: number;
  /** "192.168.1.0/24" */
  subnet: string;
  first: string;
  last: string;
  size: number;
  leasetime: string;
  /** False for dynamicdhcp '0': only static assignments are served. */
  dynamic: boolean;
  /** Addresses in the range held by an active lease that is not the holder's static assignment. */
  used: number;
  /** used / size, 0..1; undefined when the pool hands out nothing dynamically. */
  usage?: number;
  /** Every known address in the subnet, sorted by address. */
  entries: LedgerEntry[];
  issues: LedgerIssue[];
}

export interface Ledger {
  pools: LedgerPool[];
  /** Static assignments outside every DHCP subnet: shown with every pool. */
  unplaced: LedgerIssue[];
  /** False when `ip neigh` could not be read: addresses used without a lease are unknown. */
  neighborsChecked: boolean;
  statics: StaticAssignment[];
}

/** `luci-rpc getDHCPLeases` entry; `expires` is seconds left, false for a lease without expiry. */
export interface RawLease {
  macaddr: string;
  ipaddr: string;
  hostname?: string;
  expires?: number | boolean;
}

export interface LedgerInputs {
  network: Record<string, UciSection>;
  dhcp: Record<string, UciSection>;
  leases: RawLease[];
  hints: Record<string, { name?: string }>;
  /** undefined when the neighbour table is unavailable. */
  neighbors?: Neighbor[];
}

/** Neighbour states that mean nobody answered for the address. */
const GONE = new Set(['FAILED', 'INCOMPLETE']);

const listOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s+/) : []).filter(
    (s): s is string => typeof s === 'string' && !!s,
  );
const maskOf = (prefix: number) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);
const shortName = (name: unknown) =>
  typeof name === 'string' && name && name !== '*' ? name.split('.')[0] || undefined : undefined;
const unique = (list: string[]) => [...new Set(list)];

interface Range {
  network: number;
  broadcast: number;
  router: number;
  first: number;
  last: number;
}

function rangeOf(p: LedgerPool): Range {
  const mask = maskOf(p.prefix);
  const network = (ipToInt(p.routerIp) & mask) >>> 0;
  return {
    network,
    broadcast: (network | ~mask) >>> 0,
    router: ipToInt(p.routerIp),
    first: ipToInt(p.first),
    last: ipToInt(p.last),
  };
}

const inSubnet = (r: Range, n: number) => n >= r.network && n <= r.broadcast;
const inRange = (p: LedgerPool, r: Range, n: number) => p.dynamic && n >= r.first && n <= r.last;

/** DHCP pools of interfaces with a static IPv4 address; `ignore '1'` sections are off. */
function parsePools(network: Record<string, UciSection>, dhcp: Record<string, UciSection>): LedgerPool[] {
  const pools: LedgerPool[] = [];
  for (const s of Object.values(dhcp)) {
    if (s['.type'] !== 'dhcp' || s.ignore === '1' || typeof s.interface !== 'string') continue;
    const ifSection = network[s.interface];
    const addr = ifSection?.['.type'] === 'interface' ? sectionIpv4(ifSection) : undefined;
    if (!addr || addr.prefix > 30) continue;
    const mask = maskOf(addr.prefix);
    const net = (ipToInt(addr.ipaddr) & mask) >>> 0;
    const broadcast = (net | ~mask) >>> 0;
    const start = Number(s.start ?? 100) || 100;
    const limit = Number(s.limit ?? 150) || 150;
    // As OpenWrt's ipcalc.sh: start counts from the network address, the end stays below the broadcast.
    const first = net + Math.min(start, broadcast - net);
    const last = Math.min(first + limit - 1, broadcast - 1);
    pools.push({
      iface: s.interface,
      section: s['.name'],
      routerIp: addr.ipaddr,
      prefix: addr.prefix,
      subnet: `${intToIp(net)}/${addr.prefix}`,
      first: intToIp(first),
      last: intToIp(last),
      size: Math.max(0, last - first + 1),
      leasetime: String(s.leasetime ?? '12h'),
      dynamic: s.dynamicdhcp !== '0',
      used: 0,
      usage: undefined,
      entries: [],
      issues: [],
    });
  }
  return pools;
}

function parseStatics(dhcp: Record<string, UciSection>): StaticAssignment[] {
  return Object.values(dhcp).flatMap((s): StaticAssignment[] => {
    if (s['.type'] !== 'host' || !isIPv4(s.ip)) return [];
    const macs = unique(listOf(s.mac).flatMap((m) => normalizeMac(m) ?? []));
    if (!macs.length) return [];
    return [{ section: s['.name'], macs, ip: s.ip, name: typeof s.name === 'string' && s.name ? s.name : undefined }];
  });
}

/** A static assignment as it is, or as checkStaticIp would make it (no section yet for a new one). */
interface Candidate {
  ip: string;
  macs: string[];
  section?: string;
}

/** The ledger rules for one static assignment, most severe first. Needs the pools' entries filled in. */
function issuesFor(ctx: { pools: LedgerPool[]; statics: StaticAssignment[] }, s: Candidate): LedgerIssue[] {
  const n = ipToInt(s.ip);
  const base = { ip: s.ip, mac: s.macs[0] };
  const pool = ctx.pools.find((p) => inSubnet(rangeOf(p), n));
  const r = pool ? rangeOf(pool) : undefined;
  const out: LedgerIssue[] = [];
  if (!pool) out.push({ ...base, kind: 'static-outside', level: 'danger', others: [] });
  if (r && (n === r.network || n === r.broadcast || n === r.router)) {
    out.push({ ...base, kind: 'static-reserved', level: 'danger', others: [] });
  }
  const twinMacs = ctx.statics.filter((o) => o.ip === s.ip && o.section !== s.section).flatMap((o) => o.macs);
  if (twinMacs.length) out.push({ ...base, kind: 'static-duplicate', level: 'danger', others: unique(twinMacs) });
  const holders = (pool?.entries ?? []).filter(
    (e) =>
      e.ip === s.ip &&
      !s.macs.includes(e.mac) &&
      !twinMacs.includes(e.mac) &&
      (e.sources.includes('lease') || e.sources.includes('neighbor')),
  );
  if (holders.length) {
    out.push({
      ...base,
      kind: 'static-taken',
      level: 'danger',
      others: unique(holders.map((h) => h.mac)),
      via: holders.some((h) => h.sources.includes('lease')) ? 'lease' : 'neighbor',
    });
  }
  if (pool && r && inRange(pool, r, n)) out.push({ ...base, kind: 'static-in-pool', level: 'info', others: [] });
  return out;
}

export function buildLedger(input: LedgerInputs): Ledger {
  const pools = parsePools(input.network, input.dhcp);
  const statics = parseStatics(input.dhcp);
  const ranges = pools.map(rangeOf);
  const byKey = new Map<string, LedgerEntry>();

  /** The entry for an address/MAC pair inside one of the subnets; undefined outside all of them. */
  const entry = (ip: string, mac: string): LedgerEntry | undefined => {
    const n = ipToInt(ip);
    const i = ranges.findIndex((r) => inSubnet(r, n));
    if (i < 0) return undefined;
    const key = `${ip}|${mac}`;
    let e = byKey.get(key);
    if (!e) {
      e = { ip, mac, sources: [], inPool: inRange(pools[i], ranges[i], n) };
      byKey.set(key, e);
      pools[i].entries.push(e);
    }
    return e;
  };
  const seen = (e: LedgerEntry, source: LedgerSource) => {
    if (!e.sources.includes(source)) e.sources.push(source);
  };

  for (const s of statics) {
    for (const mac of s.macs) {
      const e = entry(s.ip, mac);
      if (!e) continue;
      seen(e, 'static');
      e.hostSection = s.section;
      if (!e.hostname && s.name) e.hostname = s.name;
    }
  }
  for (const l of input.leases) {
    const mac = normalizeMac(l.macaddr ?? '');
    const leaseSec = typeof l.expires === 'number' ? l.expires : null;
    if (!mac || !isIPv4(l.ipaddr) || (leaseSec !== null && leaseSec <= 0)) continue;
    const e = entry(l.ipaddr, mac);
    if (!e) continue;
    seen(e, 'lease');
    e.leaseSec = leaseSec;
    if (!e.hostname) e.hostname = shortName(l.hostname);
  }
  for (const nb of input.neighbors ?? []) {
    const mac = normalizeMac(nb.mac);
    if (!mac || !isIPv4(nb.ip) || GONE.has(nb.state)) continue;
    const e = entry(nb.ip, mac);
    if (e) seen(e, 'neighbor');
  }
  const hints = new Map(Object.entries(input.hints).map(([m, h]) => [normalizeMac(m), h]));
  for (const e of byKey.values()) {
    if (!e.hostname) e.hostname = shortName(hints.get(e.mac)?.name);
    if (!e.hostname) delete e.hostname;
  }

  for (const p of pools) {
    p.entries.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip) || a.mac.localeCompare(b.mac));
    p.used = new Set(
      p.entries.filter((e) => e.inPool && e.sources.includes('lease') && !e.sources.includes('static')).map((e) => e.ip),
    ).size;
    p.usage = p.dynamic && p.size > 0 ? p.used / p.size : undefined;
  }

  const ctx = { pools, statics };
  const unplaced: LedgerIssue[] = [];
  statics.forEach((s, i) => {
    // A shared address is reported once, on the first of its assignments.
    const found = issuesFor(ctx, s).filter(
      (x) => x.kind !== 'static-duplicate' || !statics.slice(0, i).some((o) => o.ip === s.ip),
    );
    const n = ipToInt(s.ip);
    const at = ranges.findIndex((r) => inSubnet(r, n));
    (at >= 0 ? pools[at].issues : unplaced).push(...found);
  });

  return { pools, unplaced, neighborsChecked: input.neighbors !== undefined, statics };
}

/**
 * What the ledger rules say about reserving `ip` for the device with `mac`, before saving it: the first
 * conflict, or null. Being inside the dynamic range is no conflict (dnsmasq leases a reserved address to
 * nobody else). The device's own lease, neighbour entry and current reservation don't count.
 */
export function checkStaticIp(ledger: Ledger, ip: string, mac: string): LedgerIssue | null {
  const addr = ip.trim();
  const m = normalizeMac(mac);
  if (!m || !isIPv4(addr)) return null;
  const own = ledger.statics.find((s) => s.macs.includes(m));
  const macs = [m, ...(own?.macs ?? []).filter((x) => x !== m)];
  return issuesFor(ledger, { ip: addr, macs, section: own?.section }).find((i) => i.level === 'danger') ?? null;
}

const data = <T>(r: UbusResult | undefined): T | undefined => (r?.ok ? (r.data as T) : undefined);
const values = (r: UbusResult) => data<{ values?: Record<string, UciSection> }>(r)?.values ?? {};

/** One request: DHCP and network config, leases, host names and the neighbour table. */
export async function getDhcpLedger(conn: RouterConnection): Promise<Ledger> {
  const [dhcp, network, leases, hints, neigh] = await conn.batch([
    { object: 'uci', method: 'get', params: { config: 'dhcp' } },
    { object: 'uci', method: 'get', params: { config: 'network' } },
    { object: 'luci-rpc', method: 'getDHCPLeases' },
    { object: 'luci-rpc', method: 'getHostHints' },
    { object: 'file', method: 'exec', params: { command: '/sbin/ip', params: ['-4', 'neigh', 'show'] } },
  ]);
  if (!dhcp.ok) throw dhcp.error;
  if (!network.ok) throw network.error;
  if (!leases.ok) throw leases.error;
  const neighOut = data<{ code?: number; stdout?: string }>(neigh);
  return buildLedger({
    dhcp: values(dhcp),
    network: values(network),
    leases: data<{ dhcp_leases?: RawLease[] }>(leases)?.dhcp_leases ?? [],
    hints: data<LedgerInputs['hints']>(hints) ?? {},
    neighbors: neighOut && neighOut.code === 0 ? parseNeighbors(neighOut.stdout ?? '') : undefined,
  });
}
```

- [ ] **Step 5: 跑测试，确认通过**

Run: `npx jest src/api/services/dhcp-ledger.test.ts src/api/services/interfaces-config.test.ts`
Expected: 两个文件全部 PASS（`interfaces-config` 的现有测试保证改名没有改行为）。

- [ ] **Step 6: 类型检查和 lint**

Run: `npm run -s typecheck && npx eslint src/api/services/dhcp-ledger.ts src/api/services/dhcp-ledger.test.ts src/api/services/interfaces-config.ts --max-warnings 0`
Expected: 无输出、退出码 0。

- [ ] **Step 7: 提交**

```bash
git add src/api/services/dhcp-ledger.ts src/api/services/dhcp-ledger.test.ts src/api/services/interfaces-config.ts
git commit -m "feat(dhcp): ledger of pools, addresses and static IP conflicts"
```

---

### Task 2: 演示契约、查询 hook、操作后刷新

**Files:**
- Modify: `src/api/connection/demo/contract.test.ts`（import 区和 `describe('demo router: read services', …)` 末尾）
- Modify: `src/hooks/router-queries.ts`（import 区；`useCapabilities` 那一行后面）
- Modify: `src/features/devices/useDeviceActions.ts:24`

**Interfaces:**
- Consumes: Task 1 的 `getDhcpLedger(conn): Promise<Ledger>`、`checkStaticIp(ledger, ip, mac): LedgerIssue | null`；`useRouterQuery(key, fn, { enabled })`。
- Produces: `useDhcpLedger(enabled?: boolean)`（`src/hooks/router-queries.ts`，React Query 结果，`data: Ledger | undefined`，查询键 `['dhcp-ledger']`）。设备操作（改名、静态 IP、拉黑……）完成后同时刷新 `['clients']` 和 `['dhcp-ledger']`。

- [ ] **Step 1: 写契约测试**

`src/api/connection/demo/contract.test.ts` 的 import 区，在 `import { getClients } from '../../services/clients';` 下面加：

```ts
import { checkStaticIp, getDhcpLedger } from '../../services/dhcp-ledger';
```

在 `describe('demo router: read services', () => {` 里、`it('radios, scan, services and logs', …)` 之前加：

```ts
  it('DHCP ledger: the LAN pool, the NAS reservation inside it, and conflicts for taken addresses', async () => {
    const { conn } = demo();
    const clients = await getClients(conn);
    const nas = clients.find((c) => c.name === 'NAS')!;
    const tv = clients.find((c) => c.name === 'Living-Room-TV')!;
    const phone = clients.find((c) => c.name === 'iPhone-16-Pro')!;
    const ledger = await getDhcpLedger(conn);
    expect(ledger.neighborsChecked).toBe(true);
    expect(ledger.unplaced).toEqual([]);
    expect(ledger.pools).toHaveLength(1);
    const [lan] = ledger.pools;
    // 13 devices online with a lease; the NAS's is its reservation, so 12 count.
    expect(lan).toMatchObject({
      iface: 'lan',
      subnet: '192.168.8.0/24',
      first: '192.168.8.100',
      last: '192.168.8.249',
      size: 150,
      used: 12,
    });
    expect(lan.issues).toEqual([
      { kind: 'static-in-pool', level: 'info', ip: nas.staticIp, mac: nas.mac, others: [] },
    ]);
    expect(lan.entries.find((e) => e.mac === nas.mac)?.sources).toEqual(['static', 'lease', 'neighbor']);
    expect(checkStaticIp(ledger, nas.staticIp!, tv.mac)).toMatchObject({ kind: 'static-duplicate', others: [nas.mac] });
    expect(checkStaticIp(ledger, phone.ipv4!, tv.mac)).toMatchObject({ kind: 'static-taken', others: [phone.mac] });
    expect(checkStaticIp(ledger, '192.168.8.200', tv.mac)).toBeNull();
  });
```

- [ ] **Step 2: 跑契约测试**

Run: `npx jest src/api/connection/demo/contract.test.ts -t "DHCP ledger"`
Expected: PASS。演示路由器已经回答这 5 个调用（`uci get`、`luci-rpc.getDHCPLeases`、`luci-rpc.getHostHints`、`/sbin/ip -4 neigh show`），不需要改 `demo/`。若失败，先看是不是演示数据和本计划 §0 第 9 条的描述不符（在线设备数、地址池），按演示数据修正断言里的数字并在提交信息里写明，不要改演示数据。

- [ ] **Step 3: 加 hook**

`src/hooks/router-queries.ts` 的 import 区，在 `import { getClients } from '@/api/services/clients';` 下面加：

```ts
import { getDhcpLedger } from '@/api/services/dhcp-ledger';
```

在 `export const useCapabilities = …` 那一行后面加：

```ts
/** DHCP pools, known addresses and static IP conflicts; only read where a screen asks for it. */
export const useDhcpLedger = (enabled = true) => useRouterQuery(['dhcp-ledger'], getDhcpLedger, { enabled });
```

- [ ] **Step 4: 设备操作后刷新台账**

`src/features/devices/useDeviceActions.ts` 第 24 行

```ts
const CLIENTS = [['clients']] as const;
```

改成

```ts
/** A device action changes the device list and, through dhcp host sections, the DHCP ledger. */
const CLIENTS = [['clients'], ['dhcp-ledger']] as const;
```

- [ ] **Step 5: 检查**

Run: `npm run -s typecheck && npx eslint src/hooks/router-queries.ts src/features/devices/useDeviceActions.ts src/api/connection/demo/contract.test.ts --max-warnings 0 && npx jest src/api/connection/demo/contract.test.ts src/hooks/router-queries.test.tsx`
Expected: 类型检查和 lint 无输出；jest 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add src/api/connection/demo/contract.test.ts src/hooks/router-queries.ts src/features/devices/useDeviceActions.ts
git commit -m "feat(dhcp): ledger query, demo contract, refresh after device actions"
```

---

### Task 3: 文案（中英文字符串和说明句）

**Files:**
- Modify: `src/i18n/locales/en/network.json`、`src/i18n/locales/zh-CN/network.json`（顶层新键 `ledger`，放在最后的 `adblock` 后面）
- Modify: `src/i18n/locales/en/devices.json`、`src/i18n/locales/zh-CN/devices.json`（顶层新键 `staticConflict`，放在最后的 `split` 后面）
- Create: `src/features/dhcp-ledger/text.ts`
- Test: `src/features/dhcp-ledger/text.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `LedgerIssue`、`LedgerEntry`；`AppT`（`@/i18n`）；`formatDuration(seconds, lang)`、`type Lang`（`@/utils/format`）。
- Produces: `describeLedgerIssue(t: AppT, issue: LedgerIssue, nameOf: (mac: string) => string): string`；`entrySources(t: AppT, lang: Lang, e: LedgerEntry): string`；i18n 键 `network:ledger.*`、`devices:staticConflict.{title,consequence,confirm}`（Task 4、5 用）。

- [ ] **Step 1: 写失败的测试**

新建 `src/features/dhcp-ledger/text.test.ts`：

```ts
import type { LedgerEntry, LedgerIssue } from '@/api/services/dhcp-ledger';
import { i18n, initI18n, type AppT } from '@/i18n';

import { describeLedgerIssue, entrySources } from './text';

const M1 = '02:00:00:00:00:01';
const M2 = '02:00:00:00:00:02';
const M3 = '02:00:00:00:00:03';
const names: Record<string, string> = { [M1]: 'NAS', [M2]: 'Phone', [M3]: 'TV' };
const nameOf = (mac: string) => names[mac] ?? mac;

beforeAll(() => {
  initI18n('en');
});

const en = () => i18n.getFixedT('en') as unknown as AppT;
const zh = () => i18n.getFixedT('zh-CN') as unknown as AppT;
const issue = (p: Partial<LedgerIssue>): LedgerIssue => ({
  kind: 'static-taken',
  level: 'danger',
  ip: '192.168.1.20',
  mac: M1,
  others: [M2],
  ...p,
});

describe('describeLedgerIssue', () => {
  it('names both sides of a conflict', () => {
    expect(describeLedgerIssue(en(), issue({ via: 'lease' }), nameOf)).toBe(
      '192.168.1.20 is reserved for “NAS”, but “Phone” holds it with a lease',
    );
    expect(describeLedgerIssue(en(), issue({ via: 'neighbor' }), nameOf)).toBe(
      '192.168.1.20 is reserved for “NAS”, but “Phone” is using it',
    );
    expect(describeLedgerIssue(en(), issue({ kind: 'static-duplicate', others: [M2, M3] }), nameOf)).toBe(
      '192.168.1.20 is reserved for both “NAS” and “Phone”, “TV”',
    );
    expect(describeLedgerIssue(zh(), issue({ via: 'lease' }), nameOf)).toBe(
      '192.168.1.20 已固定给「NAS」，但「Phone」正以租约占用',
    );
    expect(describeLedgerIssue(zh(), issue({ kind: 'static-duplicate', others: [M2, M3] }), nameOf)).toBe(
      '192.168.1.20 同时固定给了「NAS」和「Phone」、「TV」',
    );
  });

  it('explains addresses that cannot work and the in-range note', () => {
    expect(describeLedgerIssue(en(), issue({ kind: 'static-outside', ip: '10.9.0.20', others: [] }), nameOf)).toBe(
      '10.9.0.20, reserved for “NAS”, is not in a LAN subnet with DHCP',
    );
    expect(describeLedgerIssue(en(), issue({ kind: 'static-reserved', ip: '192.168.1.1', others: [] }), nameOf)).toBe(
      '192.168.1.1, reserved for “NAS”, is the network, broadcast or router address',
    );
    expect(
      describeLedgerIssue(en(), issue({ kind: 'static-in-pool', level: 'info', ip: '192.168.1.120', others: [] }), nameOf),
    ).toBe('192.168.1.120, reserved for “NAS”, is inside the dynamic range; DHCP won’t give it to anyone else');
  });
});

describe('entrySources', () => {
  const entry = (p: Partial<LedgerEntry>): LedgerEntry => ({
    ip: '192.168.1.10',
    mac: M1,
    sources: ['lease'],
    inPool: false,
    ...p,
  });

  it('lists where an address was seen, with the time left on its lease', () => {
    expect(entrySources(en(), 'en', entry({ sources: ['static', 'lease', 'neighbor'], leaseSec: 7200 }))).toBe(
      'Static · Lease, 2h left · Neighbour table',
    );
    expect(entrySources(en(), 'en', entry({ leaseSec: null }))).toBe('Lease, no expiry');
    expect(entrySources(zh(), 'zh-CN', entry({ leaseSec: 7200 }))).toBe('租约，剩 2 小时');
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest src/features/dhcp-ledger/text.test.ts`
Expected: FAIL，`Cannot find module './text'`。

- [ ] **Step 3: 加英文字符串**

`src/i18n/locales/en/network.json`：在最后一个顶层键 `"adblock": { … }` 的 `}` 后面加逗号，再加：

```json
  "ledger": {
    "title": "Address Allocation",
    "pool": "DHCP Pool",
    "usage": "In use",
    "range": "Range",
    "used": "Dynamic leases",
    "usedValue": "{{used}} of {{size}}",
    "leasetime": "Lease time",
    "subnet": "Subnet",
    "staticOnly": "Static assignments only",
    "issues": "Conflicts and Notes",
    "noIssues": "No conflicts",
    "issueCount": "Conflicts: {{count}}",
    "addresses": "Known Addresses",
    "noAddresses": "No addresses yet",
    "noPool": "DHCP is not enabled on this interface",
    "noNeighbors": "The neighbour table could not be read: addresses used without a lease are not listed.",
    "footer": "Usage counts the dynamic leases inside the range. Static addresses are the DHCP reservations; an address seen only in the neighbour table has no lease.",
    "quoted": "“{{name}}”",
    "and": ", ",
    "source": {
      "static": "Static",
      "lease": "Lease, {{left}} left",
      "leaseInfinite": "Lease, no expiry",
      "neighbor": "Neighbour table"
    },
    "issue": {
      "takenLease": "{{ip}} is reserved for “{{name}}”, but {{other}} holds it with a lease",
      "takenNeighbor": "{{ip}} is reserved for “{{name}}”, but {{other}} is using it",
      "duplicate": "{{ip}} is reserved for both “{{name}}” and {{other}}",
      "outside": "{{ip}}, reserved for “{{name}}”, is not in a LAN subnet with DHCP",
      "reserved": "{{ip}}, reserved for “{{name}}”, is the network, broadcast or router address",
      "inPool": "{{ip}}, reserved for “{{name}}”, is inside the dynamic range; DHCP won’t give it to anyone else"
    }
  }
```

`src/i18n/locales/en/devices.json`：在最后一个顶层键 `"split": { … }` 的 `}` 后面加逗号，再加：

```json
  "staticConflict": {
    "title": "Reserve {{ip}} anyway?",
    "consequence": "Saving it anyway can leave a device without a working address.",
    "confirm": "Save Anyway"
  }
```

- [ ] **Step 4: 加中文字符串**

`src/i18n/locales/zh-CN/network.json`：同样位置加：

```json
  "ledger": {
    "title": "地址分配",
    "pool": "DHCP 地址池",
    "usage": "已用",
    "range": "范围",
    "used": "动态租约",
    "usedValue": "{{used}} / {{size}}",
    "leasetime": "租期",
    "subnet": "网段",
    "staticOnly": "只分配静态地址",
    "issues": "冲突和提示",
    "noIssues": "没有冲突",
    "issueCount": "冲突 {{count}} 个",
    "addresses": "已知地址",
    "noAddresses": "还没有地址",
    "noPool": "这个接口没有开启 DHCP",
    "noNeighbors": "读不到邻居表：没有租约、直接使用的地址不会列出。",
    "footer": "使用率只算地址池内的动态租约。静态地址来自 DHCP 静态分配；只在邻居表里出现的地址没有租约。",
    "quoted": "「{{name}}」",
    "and": "、",
    "source": {
      "static": "静态",
      "lease": "租约，剩 {{left}}",
      "leaseInfinite": "租约，不过期",
      "neighbor": "邻居表"
    },
    "issue": {
      "takenLease": "{{ip}} 已固定给「{{name}}」，但{{other}}正以租约占用",
      "takenNeighbor": "{{ip}} 已固定给「{{name}}」，但{{other}}正在使用",
      "duplicate": "{{ip}} 同时固定给了「{{name}}」和{{other}}",
      "outside": "固定给「{{name}}」的 {{ip}} 不在开启 DHCP 的局域网网段内",
      "reserved": "固定给「{{name}}」的 {{ip}} 是网络地址、广播地址或路由器自己的地址",
      "inPool": "固定给「{{name}}」的 {{ip}} 在动态地址池内，DHCP 不会再分给别的设备"
    }
  }
```

`src/i18n/locales/zh-CN/devices.json`：同样位置加：

```json
  "staticConflict": {
    "title": "仍然把 {{ip}} 固定下来？",
    "consequence": "仍然保存，可能有设备拿不到能用的地址。",
    "confirm": "仍然保存"
  }
```

- [ ] **Step 5: 写实现**

新建 `src/features/dhcp-ledger/text.ts`：

```ts
import type { LedgerEntry, LedgerIssue } from '@/api/services/dhcp-ledger';
import type { AppT } from '@/i18n';
import { formatDuration, type Lang } from '@/utils/format';

/** One sentence for a ledger issue; `nameOf` turns a MAC into the name the app shows for it. */
export function describeLedgerIssue(t: AppT, issue: LedgerIssue, nameOf: (mac: string) => string): string {
  const ip = issue.ip;
  const name = nameOf(issue.mac);
  const other = issue.others.map((m) => t('network:ledger.quoted', { name: nameOf(m) })).join(t('network:ledger.and'));
  switch (issue.kind) {
    case 'static-taken':
      return issue.via === 'neighbor'
        ? t('network:ledger.issue.takenNeighbor', { ip, name, other })
        : t('network:ledger.issue.takenLease', { ip, name, other });
    case 'static-duplicate':
      return t('network:ledger.issue.duplicate', { ip, name, other });
    case 'static-outside':
      return t('network:ledger.issue.outside', { ip, name });
    case 'static-reserved':
      return t('network:ledger.issue.reserved', { ip, name });
    case 'static-in-pool':
      return t('network:ledger.issue.inPool', { ip, name });
  }
}

/** Where an address was seen: "Static · Lease, 2h left · Neighbour table". */
export function entrySources(t: AppT, lang: Lang, e: LedgerEntry): string {
  return e.sources
    .map((s) => {
      if (s === 'static') return t('network:ledger.source.static');
      if (s === 'neighbor') return t('network:ledger.source.neighbor');
      return typeof e.leaseSec === 'number'
        ? t('network:ledger.source.lease', { left: formatDuration(e.leaseSec, lang) })
        : t('network:ledger.source.leaseInfinite');
    })
    .join(' · ');
}
```

- [ ] **Step 6: 跑测试，确认通过**

Run: `npx jest src/features/dhcp-ledger/text.test.ts src/i18n/i18n.test.ts`
Expected: 全部 PASS（`i18n.test.ts` 检查两种语言键一致、没有空串、`{{变量}}` 一致）。

- [ ] **Step 7: 类型检查和 lint**

Run: `npm run -s typecheck && npx eslint src/features/dhcp-ledger --max-warnings 0`
Expected: 无输出。`switch` 覆盖了 `LedgerIssueKind` 的全部五种，TypeScript 不报"not all code paths return a value"。

- [ ] **Step 8: 提交**

```bash
git add src/i18n/locales/en/network.json src/i18n/locales/zh-CN/network.json src/i18n/locales/en/devices.json src/i18n/locales/zh-CN/devices.json src/features/dhcp-ledger/text.ts src/features/dhcp-ledger/text.test.ts
git commit -m "feat(dhcp): ledger strings in English and Chinese"
```

---

### Task 4: 台账页和 LAN 接口页的入口

**Files:**
- Create: `src/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface].tsx`
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx`
- Test: `src/features/dhcp-ledger/screens.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `useDhcpLedger(enabled)`；Task 3 的 `describeLedgerIssue`、`entrySources` 和 `network:ledger.*`；现有 `useClients()`、`deviceHref(mac)`（`@/features/devices/DeviceRow`）、`RingGauge`、`InfoGrid`、`ListSection`/`ListRow`、`Banner`/`EmptyState`/`ErrorState`/`Skeleton`、`formatPercent`。
- Produces: 路由 `/network/ledger/<iface>`；testID：接口页 `iface-ledger`；台账页 `ledger-pool-<iface>`、`ledger-issue-<kind>-<ip>`、`ledger-no-issues`、`ledger-entry-<ip>`。Task 5 往同一个测试文件里追加用例。

- [ ] **Step 1: 写失败的测试**

新建 `src/features/dhcp-ledger/screens.test.tsx`：

```tsx
/**
 * The DHCP ledger against the demo router: the LAN interface page links to it, the ledger page shows the pool,
 * the NAS reservation note and the addresses. Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import RouteLinkNative from 'routelink-native';

import { resetDemoConnection } from '@/api/connection/manager';
import InterfaceScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface]';
import LedgerScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface]';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
    HeaderButton: () => null,
  };
});

const queryClients: QueryClient[] = [];
function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  queryClients.push(client);
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => {
  initI18n('en');
});

afterEach(() => {
  // Stop the polling so nothing outlives the test.
  queryClients.splice(0).forEach((c) => c.clear());
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
  (RouteLinkNative.getNetworkInfo as jest.Mock).mockResolvedValue({
    isWifi: false,
    ip: null,
    netmask: null,
    gateway: null,
    ifname: null,
  });
});

describe('LAN interface page', () => {
  it('links to the ledger, showing the pool usage', async () => {
    mockParams = { iface: 'lan' };
    await render(wrap(<InterfaceScreen />));
    await waitFor(() => expect(screen.getByTestId('iface-ledger')).toBeTruthy());
    // 12 dynamic leases in a pool of 150.
    expect(screen.getByText('8%')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('iface-ledger'));
    expect(mockPush).toHaveBeenCalledWith('/network/ledger/lan');
  });
});

describe('ledger page', () => {
  it('shows the LAN pool, the NAS note and the known addresses', async () => {
    mockParams = { iface: 'lan' };
    await render(wrap(<LedgerScreen />));
    await waitFor(() => expect(screen.getByTestId('ledger-pool-lan')).toBeTruthy());
    expect(screen.getByText('192.168.8.100 – 192.168.8.249')).toBeTruthy();
    expect(screen.getByText('12 of 150')).toBeTruthy();
    expect(screen.getByText(/reserved for “NAS”, is inside the dynamic range/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('ledger-entry-192.168.8.101'));
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/device\//));
  });

  it('says so for an interface without DHCP', async () => {
    mockParams = { iface: 'wan' };
    await render(wrap(<LedgerScreen />));
    await waitFor(() => expect(screen.getByText('DHCP is not enabled on this interface')).toBeTruthy());
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest src/features/dhcp-ledger/screens.test.tsx`
Expected: FAIL，`Cannot find module '@/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface]'`。

- [ ] **Step 3: 写台账页**

新建 `src/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface].tsx`：

```tsx
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { deviceHref } from '@/features/devices/DeviceRow';
import { describeLedgerIssue, entrySources } from '@/features/dhcp-ledger/text';
import { useClients, useDhcpLedger } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { RingGauge } from '@/ui/charts/RingGauge';
import { Banner, EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { InfoGrid } from '@/ui/InfoGrid';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { formatPercent } from '@/utils/format';

/** DHCP ledger of one LAN interface: pool usage, then conflicts and notes, then every known address. */
export default function LedgerScreen() {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const { colors } = useTheme();
  const { iface } = useLocalSearchParams<{ iface: string }>();
  const ledger = useDhcpLedger();
  const clients = useClients();
  const pool = ledger.data?.pools.find((p) => p.iface === iface);
  const nameOf = (mac: string) =>
    clients.data?.find((c) => c.mac === mac)?.name ?? pool?.entries.find((e) => e.mac === mac)?.hostname ?? mac;

  const body = () => {
    if (!ledger.data) {
      if (ledger.isError) return <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} />;
      return (
        <View style={styles.loading}>
          <Skeleton height={140} radius={22} />
          <Skeleton height={200} radius={22} />
        </View>
      );
    }
    if (!pool) return <EmptyState icon="network" title={t('network:ledger.noPool')} />;
    // Conflicts first, notes after them.
    const issues = [...pool.issues, ...ledger.data.unplaced].sort(
      (a, b) => Number(a.level === 'info') - Number(b.level === 'info'),
    );
    return (
      <>
        {ledger.data.neighborsChecked ? null : <Banner tone="warning" text={t('network:ledger.noNeighbors')} />}
        <GlassCard
          title={t('network:ledger.pool')}
          subtitle={pool.iface.toUpperCase()}
          icon="pin"
          testID={`ledger-pool-${pool.iface}`}>
          <View style={styles.poolRow}>
            <RingGauge
              value={pool.usage ?? null}
              label={t('network:ledger.usage')}
              centerText={pool.usage === undefined ? '—' : formatPercent(pool.usage)}
            />
            <View style={styles.flex}>
              <InfoGrid
                items={[
                  { label: t('network:ledger.range'), value: `${pool.first} – ${pool.last}`, wide: true, selectable: true },
                  {
                    label: t('network:ledger.used'),
                    value: pool.dynamic
                      ? t('network:ledger.usedValue', { used: pool.used, size: pool.size })
                      : t('network:ledger.staticOnly'),
                    wide: true,
                  },
                  { label: t('network:ledger.leasetime'), value: pool.leasetime },
                  { label: t('network:ledger.subnet'), value: pool.subnet, selectable: true },
                ]}
              />
            </View>
          </View>
        </GlassCard>
        <ListSection title={t('network:ledger.issues')}>
          {issues.length ? (
            issues.map((issue) => (
              <ListRow
                key={`${issue.kind}-${issue.ip}-${issue.mac}`}
                icon={issue.level === 'danger' ? 'warning' : 'info'}
                iconColor={issue.level === 'danger' ? colors.danger : colors.accent}
                title={describeLedgerIssue(t, issue, nameOf)}
                testID={`ledger-issue-${issue.kind}-${issue.ip}`}
              />
            ))
          ) : (
            <ListRow icon="check" title={t('network:ledger.noIssues')} testID="ledger-no-issues" />
          )}
        </ListSection>
        <ListSection title={t('network:ledger.addresses')} footer={t('network:ledger.footer')}>
          {pool.entries.length ? (
            pool.entries.map((e) => (
              <ListRow
                key={`${e.ip}-${e.mac}`}
                title={e.ip}
                subtitle={entrySources(t, lang, e)}
                value={nameOf(e.mac)}
                detail={[e.mac]}
                // Every MAC here is in the device list too: getClients reads the same leases, neighbours
                // and host sections.
                chevron
                onPress={() => nav.push(deviceHref(e.mac))}
                testID={`ledger-entry-${e.ip}`}
              />
            ))
          ) : (
            <ListRow title={t('network:ledger.noAddresses')} />
          )}
        </ListSection>
      </>
    );
  };

  return <Screen title={t('network:ledger.title')}>{body()}</Screen>;
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
  poolRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.l },
  flex: { flex: 1 },
});
```

- [ ] **Step 4: 接口页加"地址分配"一行**

`src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx`：

import 区，把

```tsx
import { useDeviceCounters, useInterfaces, useRouterMutation } from '@/hooks/router-queries';
```

改成

```tsx
import { useDeviceCounters, useDhcpLedger, useInterfaces, useRouterMutation } from '@/hooks/router-queries';
```

在 `import { InfoGrid } from '@/ui/InfoGrid';` 下面加：

```tsx
import { ListRow, ListSection } from '@/ui/ListSection';
```

把

```tsx
import { formatBytes, formatDuration, formatLinkSpeed, protoLabel } from '@/utils/format';
```

改成

```tsx
import { formatBytes, formatDuration, formatLinkSpeed, formatPercent, protoLabel } from '@/utils/format';
```

在 `const i = interfaces.data?.find((x) => x.name === iface);` 下面（早返回 `if (!i)` 之前，hook 顺序不变）加：

```tsx
  // Only an interface with a static address can serve DHCP; the ledger is read for those alone.
  const ledger = useDhcpLedger(i?.proto === 'static');
```

在 `const editable = i.name === 'lan' || i.name === 'wan';` 下面加：

```tsx
  const pool = ledger.data?.pools.find((p) => p.iface === i.name);
  const conflicts = pool
    ? [...pool.issues, ...(ledger.data?.unplaced ?? [])].filter((x) => x.level === 'danger').length
    : 0;
```

在地址卡片（`<GlassCard title={t('network:detail.addresses')} icon="globe">…</GlassCard>`）的结束标签后面、`{c ? (` 之前加：

```tsx
        {pool ? (
          <ListSection>
            <ListRow
              icon="pin"
              title={t('network:ledger.title')}
              subtitle={conflicts ? t('network:ledger.issueCount', { count: conflicts }) : undefined}
              value={pool.usage === undefined ? undefined : formatPercent(pool.usage)}
              chevron
              onPress={() => nav.push(`/network/ledger/${i.name}`)}
              testID="iface-ledger"
            />
          </ListSection>
        ) : null}
```

- [ ] **Step 5: 跑测试，确认通过**

Run: `npx jest src/features/dhcp-ledger/screens.test.tsx`
Expected: 3 个用例 PASS。

- [ ] **Step 6: 类型检查和 lint**

Run: `npm run -s typecheck && npx eslint "src/app/(tabs)/(overview,devices,wireless,network,more)/network" src/features/dhcp-ledger --max-warnings 0`
Expected: 无输出。

- [ ] **Step 7: 提交**

```bash
git add "src/app/(tabs)/(overview,devices,wireless,network,more)/network/ledger/[iface].tsx" "src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx" src/features/dhcp-ledger/screens.test.tsx
git commit -m "feat(dhcp): ledger page, linked from the LAN interface"
```

---

### Task 5: 设置静态 IP 前检查冲突

**Files:**
- Create: `src/features/devices/StaticIpPrompt.tsx`
- Modify: `src/features/devices/DeviceDetail.tsx`（import 区第 5、6、18 行；静态 IP 的 `<PromptSheet visible={dialog === 'static'} …/>`）
- Test: `src/features/dhcp-ledger/screens.test.tsx`（追加）

**Interfaces:**
- Consumes: Task 1 的 `checkStaticIp`、`LedgerIssue`；Task 2 的 `useDhcpLedger(enabled)`；Task 3 的 `describeLedgerIssue` 和 `devices:staticConflict.*`；现有 `staticIpChanges(client, ip, clients)`（抛 `ActionError`）、`PromptSheet`、`RiskConfirm`、`describeError`。
- Produces: `StaticIpPrompt({ visible, client, clients, onCancel, onSave }: { visible: boolean; client: Client; clients: Client[]; onCancel(): void; onSave(ip: string): void })`；`onSave` 收到去掉空白的地址。

- [ ] **Step 1: 追加失败的测试**

`src/features/dhcp-ledger/screens.test.tsx`：

import 区，把

```tsx
import { resetDemoConnection } from '@/api/connection/manager';
```

改成

```tsx
import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { getClients } from '@/api/services/clients';
```

在 `import { ActiveRouterProvider } …` 上面加：

```tsx
import { StaticIpPrompt } from '@/features/devices/StaticIpPrompt';
```

文件末尾加：

```tsx
describe('static IP prompt', () => {
  async function setup() {
    const list = await getClients(getDemoConnection());
    const tv = list.find((c) => c.name === 'Living-Room-TV')!;
    const phone = list.find((c) => c.name === 'iPhone-16-Pro')!;
    const onSave = jest.fn();
    await render(wrap(<StaticIpPrompt visible client={tv} clients={list} onCancel={jest.fn()} onSave={onSave} />));
    return { phone, onSave };
  }

  it('saves a free address straight away', async () => {
    const { onSave } = await setup();
    await fireEvent.changeText(screen.getByTestId('prompt-input'), ' 192.168.8.200 ');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('192.168.8.200'));
  });

  it('asks again before reserving an address another device holds', async () => {
    const { phone, onSave } = await setup();
    await fireEvent.changeText(screen.getByTestId('prompt-input'), phone.ipv4!);
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        screen.getByText(`${phone.ipv4} is reserved for “Living-Room-TV”, but “iPhone-16-Pro” holds it with a lease`),
      ).toBeTruthy(),
    );
    expect(onSave).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save Anyway' }));
    expect(onSave).toHaveBeenCalledWith(phone.ipv4);
  });
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest src/features/dhcp-ledger/screens.test.tsx`
Expected: FAIL，`Cannot find module '@/features/devices/StaticIpPrompt'`。

- [ ] **Step 3: 写 `StaticIpPrompt`**

新建 `src/features/devices/StaticIpPrompt.tsx`：

```tsx
import { useState } from 'react';

import { ActionError } from '@/api/services/action-error';
import { staticIpChanges } from '@/api/services/client-actions';
import type { Client } from '@/api/services/clients';
import { checkStaticIp, type LedgerIssue } from '@/api/services/dhcp-ledger';
import { describeLedgerIssue } from '@/features/dhcp-ledger/text';
import { useDhcpLedger } from '@/hooks/router-queries';
import { useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { PromptSheet } from '@/ui/PromptSheet';
import { RiskConfirm } from '@/ui/RiskConfirm';

/**
 * The "Static IP" prompt of a device. Before saving, the address is checked against the DHCP ledger: one that
 * another device holds, that is reserved twice or that cannot work on the LAN asks for a second confirmation.
 * When the ledger cannot be read the address is saved without the check, as before.
 */
export function StaticIpPrompt({
  visible,
  client,
  clients,
  onCancel,
  onSave,
}: {
  visible: boolean;
  client: Client;
  clients: Client[];
  onCancel(): void;
  onSave(ip: string): void;
}) {
  const t = useT();
  const ledger = useDhcpLedger(visible);
  const [conflict, setConflict] = useState<{ ip: string; issue: LedgerIssue } | null>(null);
  const nameOf = (mac: string) => clients.find((c) => c.mac === mac)?.name ?? mac;

  const submit = async (raw: string) => {
    const ip = raw.trim();
    const data = ledger.data ?? (await ledger.refetch()).data;
    const issue = data ? checkStaticIp(data, ip, client.mac) : null;
    if (issue) setConflict({ ip, issue });
    else onSave(ip);
  };

  return (
    <>
      <PromptSheet
        visible={visible && !conflict}
        title={client.isStatic ? t('devices:actions.staticIpEdit') : t('devices:actions.staticIp')}
        initialValue={client.staticIp ?? client.ipv4 ?? ''}
        placeholder="192.168.1.100"
        hint={`${t('devices:confirm.staticConsequence')} ${t('devices:confirm.applyConsequence')}`}
        confirmLabel={t('save')}
        inputProps={{
          keyboardType: 'numbers-and-punctuation',
          monospace: true,
        }}
        validate={(ip) => {
          try {
            staticIpChanges(client, ip, clients);
            return undefined;
          } catch (e) {
            return e instanceof ActionError ? describeError(t, e).title : String(e);
          }
        }}
        onCancel={onCancel}
        onSubmit={(ip) => void submit(ip)}
      />
      <RiskConfirm
        visible={visible && !!conflict}
        level="medium"
        disruptive
        title={t('devices:staticConflict.title', { ip: conflict?.ip ?? '' })}
        consequences={
          conflict
            ? [describeLedgerIssue(t, conflict.issue, nameOf), t('devices:staticConflict.consequence')]
            : []
        }
        confirmLabel={t('devices:staticConflict.confirm')}
        onCancel={() => {
          setConflict(null);
          onCancel();
        }}
        onConfirm={() => {
          const ip = conflict?.ip;
          setConflict(null);
          if (ip) onSave(ip);
        }}
      />
    </>
  );
}
```

- [ ] **Step 4: 设备详情改用它**

`src/features/devices/DeviceDetail.tsx`：

删掉这三行 import（替换后不再用到）：

```tsx
import { ActionError } from '@/api/services/action-error';
import { staticIpChanges } from '@/api/services/client-actions';
```

```tsx
import { describeError } from '@/ui/errorText';
```

在 `import { PresenceAlertSection } from '@/features/presence/PresenceAlertSection';` 下面加：

```tsx
import { StaticIpPrompt } from '@/features/devices/StaticIpPrompt';
```

把整段

```tsx
      <PromptSheet
        visible={dialog === 'static'}
        title={client.isStatic ? t('devices:actions.staticIpEdit') : t('devices:actions.staticIp')}
        initialValue={client.staticIp ?? client.ipv4 ?? ''}
        placeholder="192.168.1.100"
        hint={`${t('devices:confirm.staticConsequence')} ${t('devices:confirm.applyConsequence')}`}
        confirmLabel={t('save')}
        inputProps={{
          keyboardType: 'numbers-and-punctuation',
          monospace: true,
        }}
        validate={(ip) => {
          try {
            staticIpChanges(client, ip, clients);
            return undefined;
          } catch (e) {
            return e instanceof ActionError ? describeError(t, e).title : String(e);
          }
        }}
        onCancel={close}
        onSubmit={(ip) => {
          close();
          actions.reserve(client, ip.trim(), clients);
        }}
      />
```

换成

```tsx
      <StaticIpPrompt
        visible={dialog === 'static'}
        client={client}
        clients={clients}
        onCancel={close}
        onSave={(ip) => {
          close();
          actions.reserve(client, ip, clients);
        }}
      />
```

`PromptSheet` 的 import 保留（改名的输入框还在用）。

- [ ] **Step 5: 跑测试，确认通过**

Run: `npx jest src/features/dhcp-ledger/screens.test.tsx`
Expected: 5 个用例全部 PASS。

- [ ] **Step 6: 类型检查和 lint**

Run: `npm run -s typecheck && npx eslint src/features/devices src/features/dhcp-ledger --max-warnings 0`
Expected: 无输出（若报 `DeviceDetail.tsx` 里有未使用的 import，删掉它）。

- [ ] **Step 7: 提交**

```bash
git add src/features/devices/StaticIpPrompt.tsx src/features/devices/DeviceDetail.tsx src/features/dhcp-ledger/screens.test.tsx
git commit -m "feat(dhcp): check a static IP against the ledger before saving"
```

---

### Task 6: 总检查和收尾

**Files:** 无新改动（只在检查发现问题时修）。

**Interfaces:**
- Consumes: Task 1–5 的全部产物。
- Produces: 通过 `scripts/verify.sh` 的分支 `claude/dhcp-ledger`，本地提交，不推送。

- [ ] **Step 1: 全量门禁**

Run: `TMPDIR=E:/tmp/routelink-dhcp-ledger scripts/verify.sh --cacheDirectory=E:/tmp/routelink-dhcp-ledger/jest`
Expected: 最后一行 `verify: ok`；`Tests:` 一行没有 failed。

- [ ] **Step 2: 在 App 里看一眼（演示模式）**

有开发版时：`npm start`，进演示模式 → 网络 → LAN：地址卡片下有"地址分配 8%"；点进去：地址池卡片（`192.168.8.100 – 192.168.8.249`、`12 / 150`）、"冲突和提示"里一条 NAS 在池内的提示、已知地址列表，点在线设备进设备详情。设备详情 → 设置静态 IP → 输入别的在线设备的地址 → 保存，出现"仍然把 … 固定下来？"。中英文各看一次。没有开发版就跳过这一步，在交付说明里写明"未在真机/模拟器上看过"。

- [ ] **Step 3: 清理 E 盘临时目录**

Run: `rm -rf E:/tmp/routelink-dhcp-ledger`
Expected: 无输出。

- [ ] **Step 4: 交付**

不推送、不开 PR。向用户报告：分支名、5 个提交、`verify: ok`、Step 2 是否做过，问是否推送并开 PR（PR 描述按设计 §C 写，注明 §0 里和设计不同的 10 条决定）。

---

## 3. 自查记录

- **设计覆盖**：§C 服务一次批量读取（Task 1 `getDhcpLedger`，多读了邻居表，见 §0-1）；地址池起始/大小/租期/子网/使用率（Task 1 `parsePools`、`used`/`usage`）；地址列表的来源/MAC/主机名/到期（`LedgerEntry`）；三种 `danger` 冲突和 `info` 提示（`issuesFor`，另加 `static-reserved`，见 §0-2）；`checkStaticIp` 复用同一套规则（Task 1）；设备详情保存前检查并再确认（Task 5）；LAN 接口页"地址分配"一行和台账页的三段布局（Task 4）；演示（Task 2 契约测试，§0-9）；中英文（Task 3）；`verify.sh`（Task 6）。
- **占位符**：无 TBD / TODO；每个改代码的步骤都给了完整代码或精确的替换前后文本。
- **名字一致**：`sectionIpv4`、`buildLedger`、`checkStaticIp`、`getDhcpLedger`、`useDhcpLedger`、`describeLedgerIssue`、`entrySources`、`StaticIpPrompt`，以及 testID `iface-ledger`、`ledger-pool-<iface>`、`ledger-entry-<ip>`、`ledger-issue-<kind>-<ip>`，在定义和使用处一致；查询键 `['dhcp-ledger']` 在 hook 和 `useDeviceActions` 里一致。
