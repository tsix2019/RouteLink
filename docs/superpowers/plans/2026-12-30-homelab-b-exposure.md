# 借鉴 homelab-os（B）实施计划：对外暴露面 + UPnP 映射

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 设计文档：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"设计"）§0 总体、§B、§测试。本计划只做 B；A、C–G 各有自己的计划和 PR。

**Goal:** 安全体检页新增"对外开放"分区：把防火墙配置、UPnP 租约和路由器正在生效的 nft 规则对齐，列出每个从外网进来的入口并标出是否一致；UPnP 映射可以在 App 里撤销；配置之外被打开的端口计入体检评分。

**Architecture:** 新模块 `src/api/services/exposure/`（`types.ts` 共享类型和端口规整，`upnp.ts` 租约读取与撤销，`nft.ts` 解析 `nft -j` 输出，`index.ts` 配置侧、合并和 `getExposure`）。全部解析和判断是纯函数；读路由器只用 `uci get`、`cgiExec`（`/usr/sbin/nft`）、`cgiRead`（租约文件）和 `luci.upnp delete_rule`。`getAuditSnapshot` 把结果放进 `AuditSnapshot.exposure`，`auditRouter` 据此给出 `kernel-only` 警告；界面是 `src/features/security-audit/ExposureSection.tsx`。演示连接按自己的 uci 现编 fw4 规则集，所以演示里改防火墙也能对上。

**Tech Stack:** TypeScript、React Native（Expo SDK 57、Expo Router）、React Query、jest-expo、@testing-library/react-native；路由器侧 OpenWrt fw4（nftables）、miniupnpd、luci-app-upnp。

## Global Constraints

- 只借 homelab-os 的思路和阈值，不搬代码（设计开头）。
- 分层照旧：界面 → hooks → `src/api/services` → 协议 → `RouterConnection`；界面不直接调 ubus（CLAUDE.md）。
- 每项都要有演示模式实现（`src/api/connection/demo/`）和中英文字符串（设计开头）。
- B 在 App 侧解析路由器原始数据，没装插件也可用；不改插件、不改 `AGENT_API`（设计 §0）。
- 读不到 nft（fw3 或没有 `nft`）时只返回配置侧和 UPnP，标 `kernelChecked: false`，界面注明"无法核对内核规则"（设计 §B）。
- 撤销 UPnP 映射经 `RiskConfirm` 确认，撤销后重新读取（设计 §B）。
- 安全体检的评分规则里，`kernel-only` 记为警告（设计 §B）。
- 演示路由器有一条端口转发、一条 UPnP 映射、一条 `kernel-only` 规则（设计 §B）。
- 所有解析和判断写成纯函数，jest 覆盖；`nft -j` 夹具放 `test/fixtures`，已脱敏（设计 §测试）。夹具和测试里只用保留地址 `192.0.2.x`、`198.51.100.x`，MAC 只用 `02:…`；不放真实路由器数据、地址或密码（CLAUDE.md）。
- 演示连接的契约测试（`demo/*.contract.test.ts`）覆盖新增调用（设计 §测试）。
- i18n：所有新字符串同时进 `en` 和 `zh-CN`，键相同、无空串、`{{变量}}` 一致，`i18n.test.ts` 把关（设计 §测试、CLAUDE.md）。
- 代码和代码注释用英文；本计划和设计用中文（CLAUDE.md）。
- 每个 PR 过 `scripts/verify.sh`（设计 §测试）；本子项目单独一个 PR（设计 §0）。
- 临时文件和缓存放 E 盘：开工前 `export TMP=E:/tmp/routelink-b-exposure TEMP=E:/tmp/routelink-b-exposure TMPDIR=/e/tmp/routelink-b-exposure && mkdir -p /e/tmp/routelink-b-exposure`（jest 缓存跟着 TMP 走），做完删掉这个目录。
- 本地 Docker 测试路由器是各工作树共用的：不要跑 `scripts/dev-router.sh up`；集成测试交给 CI（`integration.yml` 在 `src/api/**`、`test/integration/**` 变动时跑）。

---

## 0. 和设计不同的决定

1. **模块是目录** `src/api/services/exposure/`（`index.ts` 为入口），不是单个 `exposure.ts`：nft 解析、UPnP、合并三块各自一个文件，导入路径仍是 `@/api/services/exposure`。
2. **`luci.upnp` 的方法名是 `delete_rule`**，参数 `{ token }` 是租约文件里的行号（从 1 起）：luci-app-upnp 的 ucode 实现就是 `sed -i -e '<行号>d' <租约文件>` 再 `/etc/init.d/miniupnpd restart`。设计写的 `deleteRule` 不存在。行号会随 miniupnpd 增删映射而变，所以撤销前先重读租约文件、按（协议、外部端口、地址、内部端口）找到当前行号再删；没有 `luci.upnp` 时自己执行同样的两步。
3. **其他表只认 DNAT**：nftables 里一个基础链 `accept` 之后，同一钩子上别的基础链仍会处理这个包，所以别的表在 `input` 钩子上的 `accept` 越不过 fw4 自己的 `input` 链，不算入口；能真正打开入口的是 `prerouting` 钩子上 nat 链里的 `dnat`（fw4 的 `forward_wan` 里有 `ct status dnat accept`，被 DNAT 的连接都会放行）。所以"其他程序"只列 nat/prerouting 链里的 `dnat`。
4. **fw4 的钩子链也要看**：`src '*'` 的规则 fw4 写在 `input` / `forward` 链本身，不在 `input_wan` 里。钩子链里带 `iifname` 条件的规则（按区域分派、`lo`）跳过，其余带端口的 `accept` 记下；钩子链里的跳转不跟（区域链另外从头走）。
5. **多一个状态 `unchecked`**：读不到内核规则时每条记为 `unchecked`（设计只有三种状态，没说读不到时怎么标）。
6. **OpenWrt 默认规则不列出**：`Allow-DHCP-Renew`（udp 68）、`Allow-DHCPv6`（udp 546）、`Allow-ISAKMP`（udp 500）标 `builtin`，界面只在页脚写"另有 N 条默认规则"；它们不参与警告。
7. **内核里有、租约文件里没有的 UPnP 映射**（upnpd 没设 `upnp_lease_file` 时就是这样）标 `kernel-only`、来源 UPnP，照样列出，但不计入体检警告，也不能撤销（没有行号）。
8. **`nft -j -t list ruleset`**：`-t` 不输出集合元素，免得 banIP 之类的大集合把输出撑到几 MB；用绝对路径 `/usr/sbin/nft`（旧版 cgi-io 不查 PATH）。读不到或输出不是 JSON（cgi-io 在 execv 失败时仍回 200）都按"读不到"处理。
9. **不做左滑**：App 里没有左滑组件，UPnP 行右侧放"撤销"按钮，点开同样走 `RiskConfirm`。确认框说明设备之后可能重新申请，要彻底禁止得关 UPnP。
10. **IPv6 的 UPnP 租约**（`upnp_lease_file6`，pinhole）不在本次范围。
11. **演示的体检分数从 90 变成 80**（多了 `kernel-only` 警告），修好 UPnP 后是 90 而不是 100；相关测试一并改。
12. **`DemoConnection` 增加 `cgiRead`**：转给演示的 `file read` 处理；adblock 的演示读运行状态也会走这条路，结果不变。

## 1. 文件结构

新建：

| 文件 | 职责 |
|---|---|
| `src/api/services/exposure/upnp.ts` | `UpnpLease`、租约文件路径、租约解析和读取、`revokeUpnp` |
| `src/api/services/exposure/types.ts` | 暴露面的共享类型、`exposureKey`、`normalizePort` |
| `src/api/services/exposure/nft.ts` | `parseNftExposure`：遍历 `nft -j` 输出，收集内核侧入口 |
| `src/api/services/exposure/index.ts` | `configExposure`、`mergeExposure`、`getExposure`，并转出其余导出 |
| `src/api/services/exposure/upnp.test.ts`、`nft.test.ts`、`exposure.test.ts` | 单元测试 |
| `test/fixtures/handmade/nft-ruleset-fw4.json` | 虚构的 fw4 规则集（含一张非 fw4 表） |
| `src/api/connection/demo/exposure.ts` | 演示：UPnP 租约、按 uci 生成的 nft 规则集、`luci.upnp.delete_rule` |
| `src/api/connection/demo/exposure.contract.test.ts` | 演示契约测试 |
| `src/features/security-audit/exposure-view.ts` + `.test.ts` | 列表的纯展示逻辑 |
| `src/features/security-audit/ExposureSection.tsx` | "对外开放"分区和撤销确认 |
| `src/features/security-audit/exposure-screen.test.tsx` | 体检页上的分区和撤销流程 |
| `test/integration/exposure.int.test.ts` | 真路由器上核对 fw4 解析（CI 跑） |

修改：`src/api/services/firewall.ts`（接收 `wanZoneNames`）、`src/features/security-audit/audit.ts`、`src/api/services/security-audit.ts`、`src/hooks/security-audit.ts`、`src/app/(tabs)/(overview,devices,wireless,network,more)/more/security.tsx`、`src/api/connection/demo/{state,handlers,connection}.ts`、`src/i18n/locales/{en,zh-CN}/{more,errors}.json`，以及 `src/features/security-audit/{audit,fixes}.test.ts`、`screen.test.tsx`。

---

### Task 1: UPnP 租约的读取和撤销

**Files:**
- Create: `src/api/services/exposure/upnp.ts`
- Create: `src/api/services/exposure/upnp.test.ts`
- Modify: `src/i18n/locales/en/errors.json`、`src/i18n/locales/zh-CN/errors.json`（`action` 末尾加 `upnp-revoke`）

**Interfaces:**
- Consumes: `exec(conn, command, params, timeoutMs?)`（`src/api/services/proxy/types.ts`）、`serviceAction(conn, name, action)`（`src/api/services/services.ts`）、`ActionError`、`UbusError`、`isIPv4`（`@/utils/net`）。
- Produces:
  - `export const DEFAULT_LEASE_FILE = '/var/run/miniupnpd.leases'`
  - `export interface UpnpLease { file: string; line: number; proto: 'tcp' | 'udp'; extPort: number; ip: string; intPort: number; expiresAt?: number; description: string }`
  - `export function upnpLeaseFile(upnpd: UciSection[]): string`
  - `export function parseUpnpLeases(text: string, file: string): UpnpLease[]`
  - `export async function readUpnpLeases(conn: RouterConnection, file: string): Promise<UpnpLease[]>`
  - `export async function revokeUpnp(conn: RouterConnection, lease: UpnpLease): Promise<void>`（失败抛 `ActionError('upnp-revoke', 原因)`）

- [ ] **Step 1: 写失败的测试**

`src/api/services/exposure/upnp.test.ts`：

```ts
import { FixtureConnection, fail, ok } from '../../../../test/fixture-connection';
import type { UciSection } from '../../uci';
import { ActionError } from '../action-error';
import { DEFAULT_LEASE_FILE, parseUpnpLeases, readUpnpLeases, revokeUpnp, upnpLeaseFile, type UpnpLease } from './upnp';

const FILE = '/var/run/miniupnpd.leases';
const TEXT = [
  'UDP:3074:192.0.2.30:3074:1800003600:Steam Deck',
  '',
  'TCP:9000:192.0.2.31:9000:0:Media:Server',
  'garbage',
  'ICMP:1:192.0.2.9:1:0:not a port',
  'TCP:80:2001:db8::1:80:0:not IPv4',
].join('\n');

const STEAM: UpnpLease = {
  file: FILE,
  line: 1,
  proto: 'udp',
  extPort: 3074,
  ip: '192.0.2.30',
  intPort: 3074,
  expiresAt: 1800003600,
  description: 'Steam Deck',
};
const MEDIA: UpnpLease = {
  file: FILE,
  line: 3,
  proto: 'tcp',
  extPort: 9000,
  ip: '192.0.2.31',
  intPort: 9000,
  description: 'Media:Server',
};

const upnpd = (values: Record<string, string>): UciSection[] => [{ '.name': 'config', '.type': 'upnpd', ...values }];

describe('parseUpnpLeases', () => {
  it('reads protocol, ports, address, expiry and description (colons included) with each line number', () => {
    expect(parseUpnpLeases(TEXT, FILE)).toEqual([STEAM, MEDIA]);
  });

  it('reads nothing from an empty file', () => {
    expect(parseUpnpLeases('', FILE)).toEqual([]);
  });
});

describe('upnpLeaseFile', () => {
  it('takes upnpd’s upnp_lease_file, else the package default', () => {
    expect(upnpLeaseFile(upnpd({ upnp_lease_file: '/tmp/upnp.leases' }))).toBe('/tmp/upnp.leases');
    expect(upnpLeaseFile(upnpd({}))).toBe(DEFAULT_LEASE_FILE);
    expect(upnpLeaseFile(upnpd({ upnp_lease_file: 'relative' }))).toBe(DEFAULT_LEASE_FILE);
    expect(upnpLeaseFile([])).toBe(DEFAULT_LEASE_FILE);
  });
});

describe('readUpnpLeases', () => {
  it('reads the file through file read when cgi-download is not there', async () => {
    const conn = new FixtureConnection('none').override('file.read', ok({ data: TEXT }));
    await expect(readUpnpLeases(conn, FILE)).resolves.toEqual([STEAM, MEDIA]);
    expect(conn.calls).toEqual([{ object: 'file', method: 'read', params: { path: FILE } }]);
  });

  it('prefers cgi-download (rpcd refuses paths behind /var/run)', async () => {
    const cgiRead = jest.fn(async () => TEXT);
    const conn = Object.assign(new FixtureConnection('none'), { cgiRead });
    await expect(readUpnpLeases(conn, FILE)).resolves.toHaveLength(2);
    expect(cgiRead).toHaveBeenCalledWith(FILE);
  });

  it('has no mappings when miniupnpd has not written the file yet', async () => {
    const conn = new FixtureConnection('none').override('file.read', fail('NOT_FOUND'));
    await expect(readUpnpLeases(conn, FILE)).resolves.toEqual([]);
  });

  it('passes other errors on', async () => {
    const conn = new FixtureConnection('none').override('file.read', fail('PERMISSION_DENIED'));
    await expect(readUpnpLeases(conn, FILE)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('revokeUpnp', () => {
  // A mapping was added in front of it since the list was read: it is on line 2 now.
  const MOVED = `TCP:5000:192.0.2.40:5000:0:Camera\n${TEXT}`;

  it('asks luci-app-upnp to drop the line the mapping is on now', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: MOVED }))
      .override('luci.upnp.delete_rule', ok({ result: 'OK' }));
    await revokeUpnp(conn, STEAM);
    expect(conn.calls.at(-1)).toEqual({ object: 'luci.upnp', method: 'delete_rule', params: { token: '2' } });
  });

  it('without luci-app-upnp, removes the line itself and restarts miniupnpd', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: MOVED }))
      .override('file.exec', ok({ code: 0 }))
      .override('rc.init', ok({}));
    await revokeUpnp(conn, STEAM);
    const rest = conn.calls.slice(-2);
    expect(rest[0]).toMatchObject({
      object: 'file',
      method: 'exec',
      params: { command: '/bin/sed', params: ['-i', '-e', '2d', FILE] },
    });
    expect(rest[1]).toMatchObject({ object: 'rc', method: 'init', params: { name: 'miniupnpd', action: 'restart' } });
  });

  it('does nothing when the mapping is already gone', async () => {
    const conn = new FixtureConnection('none').override('file.read', ok({ data: 'TCP:5000:192.0.2.40:5000:0:Camera\n' }));
    await revokeUpnp(conn, STEAM);
    expect(conn.calls.map((c) => `${c.object}.${c.method}`)).toEqual(['file.read']);
  });

  it('reports a refusal from luci-app-upnp', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: TEXT }))
      .override('luci.upnp.delete_rule', ok({ result: 'Bad request' }));
    const error = await revokeUpnp(conn, STEAM).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ActionError);
    expect(error).toMatchObject({ code: 'upnp-revoke', message: 'Bad request' });
  });

  it('reports a failed sed', async () => {
    const conn = new FixtureConnection('none')
      .override('file.read', ok({ data: TEXT }))
      .override('file.exec', ok({ code: 1, stderr: 'sed: read-only file system' }));
    await expect(revokeUpnp(conn, STEAM)).rejects.toMatchObject({
      code: 'upnp-revoke',
      message: 'sed: read-only file system',
    });
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `npx jest src/api/services/exposure/upnp.test.ts`
Expected: FAIL，`Cannot find module './upnp'`。

- [ ] **Step 3: 实现**

`src/api/services/exposure/upnp.ts`：

```ts
import { isIPv4 } from '@/utils/net';

import type { RouterConnection } from '../../connection/types';
import { UbusError } from '../../ubus/errors';
import type { UciSection } from '../../uci';
import { ActionError } from '../action-error';
import { exec } from '../proxy/types';
import { serviceAction } from '../services';

/** Where miniupnpd keeps its mappings when upnpd names no file (the package's default config). */
export const DEFAULT_LEASE_FILE = '/var/run/miniupnpd.leases';

/** A port a LAN device opened through UPnP IGD / NAT-PMP / PCP, as miniupnpd's lease file records it. */
export interface UpnpLease {
  /** The lease file it is in. */
  file: string;
  /** 1-based line in that file: what luci-app-upnp's delete_rule removes. */
  line: number;
  proto: 'tcp' | 'udp';
  extPort: number;
  ip: string;
  intPort: number;
  /** Unix seconds; unset when the mapping does not expire. */
  expiresAt?: number;
  description: string;
}

const validPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;

/** upnpd's `upnp_lease_file`, or the package default. */
export function upnpLeaseFile(upnpd: UciSection[]): string {
  const v = upnpd.find((s) => s['.type'] === 'upnpd')?.upnp_lease_file;
  return typeof v === 'string' && v.startsWith('/') ? v : DEFAULT_LEASE_FILE;
}

/**
 * miniupnpd writes "PROTO:EXTPORT:IP:INTPORT:EXPIRY:DESC" per line (EXPIRY in unix seconds, 0 for none);
 * the description may contain colons. Lines are numbered as in the file, blank ones included, so the
 * number is the one sed deletes.
 */
export function parseUpnpLeases(text: string, file: string): UpnpLease[] {
  const out: UpnpLease[] = [];
  text.split('\n').forEach((raw, i) => {
    const parts = raw.trim().split(':');
    if (parts.length < 6) return;
    const [proto, ext, ip, int, expiry] = parts;
    const p = proto.toLowerCase();
    const extPort = Number(ext);
    const intPort = Number(int);
    if ((p !== 'tcp' && p !== 'udp') || !validPort(extPort) || !validPort(intPort) || !isIPv4(ip)) return;
    const lease: UpnpLease = {
      file,
      line: i + 1,
      proto: p,
      extPort,
      ip,
      intPort,
      description: parts.slice(5).join(':').trim(),
    };
    const expiresAt = Number(expiry);
    if (Number.isInteger(expiresAt) && expiresAt > 0) lease.expiresAt = expiresAt;
    out.push(lease);
  });
  return out;
}

/** The current mappings. rpcd's `file read` refuses paths behind /var/run (a link to /tmp/run): cgi-download first. */
export async function readUpnpLeases(conn: RouterConnection, file: string): Promise<UpnpLease[]> {
  let text: string;
  try {
    text = conn.cgiRead
      ? await conn.cgiRead(file)
      : ((await conn.call<{ data?: string }>('file', 'read', { path: file })).data ?? '');
  } catch (error) {
    // miniupnpd only writes the file once there is a mapping.
    if (error instanceof UbusError && (error.code === 'NOT_FOUND' || error.code === 'NO_DATA')) return [];
    throw error;
  }
  return parseUpnpLeases(text, file);
}

const sameMapping = (a: UpnpLease, b: UpnpLease) =>
  a.proto === b.proto && a.extPort === b.extPort && a.ip === b.ip && a.intPort === b.intPort;

/** luci-app-upnp is not installed, or this session may not call it. */
const NO_LUCI_UPNP = new Set(['METHOD_NOT_FOUND', 'NOT_FOUND', 'PERMISSION_DENIED', 'ACCESS_DENIED']);

/**
 * Removes one mapping the way luci-app-upnp does: drop its line from the lease file and restart miniupnpd,
 * which restores the other mappings from the file. Lines move as miniupnpd adds and expires mappings, so
 * the file is read again first; a mapping that is already gone is left at that.
 */
export async function revokeUpnp(conn: RouterConnection, lease: UpnpLease): Promise<void> {
  const current = (await readUpnpLeases(conn, lease.file)).find((l) => sameMapping(l, lease));
  if (!current) return;
  try {
    const r = await conn.call<{ result?: string }>('luci.upnp', 'delete_rule', { token: String(current.line) });
    if (r.result && r.result !== 'OK') throw new ActionError('upnp-revoke', r.result);
    return;
  } catch (error) {
    if (!(error instanceof UbusError && NO_LUCI_UPNP.has(error.code))) throw error;
  }
  const r = await exec(conn, '/bin/sed', ['-i', '-e', `${current.line}d`, current.file]);
  if (r.code !== 0) throw new ActionError('upnp-revoke', r.stderr.trim() || `sed exited with ${r.code}`);
  await serviceAction(conn, 'miniupnpd', 'restart');
}
```

`src/i18n/locales/en/errors.json`，把

```json
    "remote-no-lan": "The LAN interface has no IPv4 address to advertise"
```

改成

```json
    "remote-no-lan": "The LAN interface has no IPv4 address to advertise",
    "upnp-revoke": "Couldn't revoke the UPnP mapping: {{message}}"
```

`src/i18n/locales/zh-CN/errors.json`，把

```json
    "remote-no-lan": "LAN 接口没有可宣告的 IPv4 地址"
```

改成

```json
    "remote-no-lan": "LAN 接口没有可宣告的 IPv4 地址",
    "upnp-revoke": "撤销 UPnP 映射失败：{{message}}"
```

- [ ] **Step 4: 运行测试，确认通过**

Run: `npx jest src/api/services/exposure/upnp.test.ts src/i18n`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/exposure/upnp.ts src/api/services/exposure/upnp.test.ts src/i18n/locales/en/errors.json src/i18n/locales/zh-CN/errors.json
git commit -m "feat(exposure): read and revoke UPnP mappings from miniupnpd's lease file"
```

---

### Task 2: 解析 `nft -j` 规则集

**Files:**
- Create: `src/api/services/exposure/types.ts`
- Create: `src/api/services/exposure/nft.ts`
- Create: `test/fixtures/handmade/nft-ruleset-fw4.json`
- Create: `src/api/services/exposure/nft.test.ts`

**Interfaces:**
- Consumes: `parsePortRange(text)`（`src/api/services/firewall.ts`）、`UpnpLease`（Task 1）。
- Produces（`types.ts`）：
  - `export type ExposureKind = 'forward' | 'rule' | 'upnp'`
  - `export type ExposureProto = 'tcp' | 'udp'`
  - `export type ExposureOrigin = 'firewall' | 'upnp' | 'other'`
  - `export type ExposureState = 'consistent' | 'config-only' | 'kernel-only' | 'unchecked'`
  - `export interface ExposureItem { kind; proto; extPort: string; target: string; intPort: string; restricted: boolean; name?: string }`（`target` 是 `'router'`、地址、或 `'zone:<区域>'`）
  - `export interface KernelItem extends ExposureItem { origin: ExposureOrigin }`
  - `export interface ExposureEntry extends ExposureItem { key: string; state: ExposureState; origin: ExposureOrigin; builtin: boolean; section?: string; lease?: UpnpLease }`
  - `export interface Exposure { entries: ExposureEntry[]; kernelChecked: boolean; upnpEnabled: boolean }`
  - `export const exposureKey: (i: ExposureItem) => string`（`kind|proto|extPort|target|intPort`）
  - `export function normalizePort(v: unknown): string | null`（`80`、`"8000:8100"`、`{ range: [8000, 8100] }` → `"80"` / `"8000-8100"`）
- Produces（`nft.ts`）：`export function parseNftExposure(json: unknown, wanZones: Iterable<string>): { checked: boolean; items: KernelItem[] }`

- [ ] **Step 1: 写夹具**

`test/fixtures/handmade/nft-ruleset-fw4.json`（虚构：fw4 表按下面 Task 3 测试里的 uci 配置编出，另手工加了一条 `tcp 2222`，miniupnpd 开了两个映射，非 fw4 表 `ip transmission` 有一条 DNAT 和一条不起作用的 `accept`）：

```json
{
  "nftables": [
    { "metainfo": { "version": "1.1.1", "release_name": "Commodore Bullmoose #2", "json_schema_version": 1 } },
    { "table": { "family": "inet", "name": "fw4", "handle": 1 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "input", "handle": 1, "type": "filter", "hook": "input", "prio": 0, "policy": "drop" } },
    { "chain": { "family": "inet", "table": "fw4", "name": "forward", "handle": 2, "type": "filter", "hook": "forward", "prio": 0, "policy": "drop" } },
    { "chain": { "family": "inet", "table": "fw4", "name": "dstnat", "handle": 3, "type": "nat", "hook": "prerouting", "prio": -100, "policy": "accept" } },
    { "chain": { "family": "inet", "table": "fw4", "name": "input_wan", "handle": 4 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "forward_wan", "handle": 5 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "dstnat_wan", "handle": 6 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "accept_to_lan", "handle": 7 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "reject_from_wan", "handle": 8 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "upnp_forward", "handle": 9 } },
    { "chain": { "family": "inet", "table": "fw4", "name": "upnp_prerouting", "handle": 10 } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input", "handle": 20, "comment": "!fw4: Accept traffic from loopback", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "lo" } },
      { "counter": { "packets": 120, "bytes": 9600 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input", "handle": 21, "comment": "!fw4: Handle inbound flows", "expr": [
      { "vmap": { "key": { "ct": { "key": "state" } }, "data": { "set": [ [ "established", { "accept": null } ], [ "related", { "accept": null } ], [ "invalid", { "drop": null } ] ] } } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input", "handle": 22, "comment": "!fw4: Handle lan IPv4/IPv6 input traffic", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "br-lan" } },
      { "jump": { "target": "input_lan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input", "handle": 23, "comment": "!fw4: Handle wan IPv4/IPv6 input traffic", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "jump": { "target": "input_wan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input", "handle": 24, "comment": "!fw4: Allow-Web-Any", "expr": [
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 8080 } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "forward", "handle": 30, "comment": "!fw4: Handle forwarded flows", "expr": [
      { "vmap": { "key": { "ct": { "key": "state" } }, "data": { "set": [ [ "established", { "accept": null } ], [ "related", { "accept": null } ], [ "invalid", { "drop": null } ] ] } } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "forward", "handle": 31, "comment": "!fw4: Handle wan IPv4/IPv6 forward traffic", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "jump": { "target": "forward_wan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "dstnat", "handle": 40, "comment": "!fw4: Handle wan IPv4/IPv6 dstnat traffic", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "jump": { "target": "dstnat_wan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input_wan", "handle": 50, "comment": "!fw4: Allow-DHCP-Renew", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "nfproto" } }, "right": "ipv4" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "udp", "field": "dport" } }, "right": 68 } },
      { "counter": { "packets": 4, "bytes": 1312 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input_wan", "handle": 51, "comment": "!fw4: Allow-Ping", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "nfproto" } }, "right": "ipv4" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "icmp", "field": "type" } }, "right": "echo-request" } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input_wan", "handle": 52, "comment": "!fw4: Allow-DHCPv6", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "nfproto" } }, "right": "ipv6" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "udp", "field": "dport" } }, "right": 546 } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input_wan", "handle": 53, "comment": "!fw4: Allow-SSH-Office", "expr": [
      { "match": { "op": "==", "left": { "payload": { "protocol": "ip", "field": "saddr" } }, "right": { "prefix": { "addr": "198.51.100.0", "len": 24 } } } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 22 } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input_wan", "handle": 54, "expr": [
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 2222 } },
      { "counter": { "packets": 31, "bytes": 1860 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "input_wan", "handle": 55, "expr": [
      { "jump": { "target": "reject_from_wan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "forward_wan", "handle": 60, "comment": "!fw4: Allow-ISAKMP", "expr": [
      { "match": { "op": "==", "left": { "payload": { "protocol": "udp", "field": "dport" } }, "right": 500 } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "jump": { "target": "accept_to_lan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "forward_wan", "handle": 61, "comment": "!fw4: Accept port forwards", "expr": [
      { "match": { "op": "in", "left": { "ct": { "key": "status" } }, "right": "dnat" } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "forward_wan", "handle": 62, "expr": [
      { "jump": { "target": "upnp_forward" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "forward_wan", "handle": 63, "expr": [
      { "jump": { "target": "reject_from_wan" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "dstnat_wan", "handle": 70, "comment": "!fw4: NAS-HTTPS", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "nfproto" } }, "right": "ipv4" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 8443 } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "dnat": { "family": "ip", "addr": "192.0.2.20", "port": 443 } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "dstnat_wan", "handle": 71, "comment": "!fw4: Game-Server", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "nfproto" } }, "right": "ipv4" } },
      { "match": { "op": "==", "left": { "meta": { "key": "l4proto" } }, "right": { "set": [ "tcp", "udp" ] } } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "th", "field": "dport" } }, "right": 27015 } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "dnat": { "family": "ip", "addr": "192.0.2.30" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "dstnat_wan", "handle": 72, "expr": [
      { "jump": { "target": "upnp_prerouting" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "accept_to_lan", "handle": 80, "comment": "!fw4: accept lan IPv4/IPv6 traffic", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "oifname" } }, "right": "br-lan" } },
      { "counter": { "packets": 0, "bytes": 0 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "reject_from_wan", "handle": 90, "comment": "!fw4: reject wan IPv4/IPv6 traffic", "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "counter": { "packets": 2048, "bytes": 98304 } },
      { "reject": { "type": "icmpx", "expr": "port-unreachable" } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "upnp_forward", "handle": 100, "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "ip", "field": "daddr" } }, "right": "192.0.2.30" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "udp", "field": "dport" } }, "right": 3074 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "upnp_forward", "handle": 101, "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "ip", "field": "daddr" } }, "right": "192.0.2.50" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 6881 } },
      { "accept": null } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "upnp_prerouting", "handle": 110, "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "udp", "field": "dport" } }, "right": 3074 } },
      { "dnat": { "family": "ip", "addr": "192.0.2.30", "port": 3074 } } ] } },
    { "rule": { "family": "inet", "table": "fw4", "chain": "upnp_prerouting", "handle": 111, "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 6881 } },
      { "dnat": { "family": "ip", "addr": "192.0.2.50", "port": 6881 } } ] } },
    { "table": { "family": "ip", "name": "transmission", "handle": 2 } },
    { "chain": { "family": "ip", "table": "transmission", "name": "prerouting", "handle": 1, "type": "nat", "hook": "prerouting", "prio": -90, "policy": "accept" } },
    { "chain": { "family": "ip", "table": "transmission", "name": "input", "handle": 2, "type": "filter", "hook": "input", "prio": 0, "policy": "accept" } },
    { "rule": { "family": "ip", "table": "transmission", "chain": "prerouting", "handle": 3, "expr": [
      { "match": { "op": "==", "left": { "meta": { "key": "iifname" } }, "right": "pppoe-wan" } },
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 51413 } },
      { "dnat": { "addr": "192.0.2.20", "port": 51413 } } ] } },
    { "rule": { "family": "ip", "table": "transmission", "chain": "input", "handle": 4, "expr": [
      { "match": { "op": "==", "left": { "payload": { "protocol": "tcp", "field": "dport" } }, "right": 51413 } },
      { "accept": null } ] } }
  ]
}
```

- [ ] **Step 2: 写失败的测试**

`src/api/services/exposure/nft.test.ts`：

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseNftExposure } from './nft';
import type { KernelItem } from './types';

const RULESET = JSON.parse(
  readFileSync(join(__dirname, '../../../../test/fixtures/handmade/nft-ruleset-fw4.json'), 'utf8'),
) as unknown;

const brief = (items: KernelItem[]) =>
  items
    .map(
      (i) =>
        `${i.origin} ${i.kind} ${i.proto} ${i.extPort}→${i.target}:${i.intPort}` +
        `${i.restricted ? ' restricted' : ''}${i.name ? ` "${i.name}"` : ''}`,
    )
    .sort();

type Expr = Record<string, unknown>;
const fw4 = (rules: { chain: string; expr: Expr[] }[]) => ({
  nftables: [
    { table: { family: 'inet', name: 'fw4', handle: 1 } },
    ...rules.map((r, i) => ({ rule: { family: 'inet', table: 'fw4', chain: r.chain, handle: 100 + i, expr: r.expr } })),
  ],
});
const dport = (protocol: string, right: unknown, op = '=='): Expr => ({
  match: { op, left: { payload: { protocol, field: 'dport' } }, right },
});
const saddr = (addr: string): Expr => ({ match: { op: '==', left: { payload: { protocol: 'ip', field: 'saddr' } }, right: addr } });
const ACCEPT: Expr = { accept: null };

describe('parseNftExposure', () => {
  it('collects what fw4 lets in from the WAN and the DNAT rules of other tables', () => {
    const r = parseNftExposure(RULESET, ['wan']);
    expect(r.checked).toBe(true);
    expect(brief(r.items)).toEqual(
      [
        // src '*' rules live in fw4's hook chains
        'firewall rule tcp 8080→router:8080 "Allow-Web-Any"',
        'firewall rule udp 68→router:68 "Allow-DHCP-Renew"',
        'firewall rule udp 546→router:546 "Allow-DHCPv6"',
        'firewall rule tcp 22→router:22 restricted "Allow-SSH-Office"',
        // added by hand: no fw4 comment
        'firewall rule tcp 2222→router:2222',
        'firewall rule udp 500→zone:lan:500 "Allow-ISAKMP"',
        'firewall forward tcp 8443→192.0.2.20:443 "NAS-HTTPS"',
        // tcpudp, and no inside port: the same as outside
        'firewall forward tcp 27015→192.0.2.30:27015 "Game-Server"',
        'firewall forward udp 27015→192.0.2.30:27015 "Game-Server"',
        // miniupnpd's DNAT rules; its filter rules repeat them and are not listed again
        'upnp upnp udp 3074→192.0.2.30:3074',
        'upnp upnp tcp 6881→192.0.2.50:6881',
        // another program's table: its DNAT counts, its input accept does not get past fw4
        'other forward tcp 51413→192.0.2.20:51413',
      ].sort(),
    );
  });

  it('cannot check anything without fw4', () => {
    expect(parseNftExposure({ nftables: [{ table: { family: 'ip', name: 'filter', handle: 1 } }] }, ['wan'])).toEqual({
      checked: false,
      items: [],
    });
    expect(parseNftExposure('nft: command not found', ['wan'])).toEqual({ checked: false, items: [] });
    expect(parseNftExposure(null, ['wan'])).toEqual({ checked: false, items: [] });
  });

  it('reads port sets and ranges', () => {
    const r = parseNftExposure(fw4([{ chain: 'input_wan', expr: [dport('tcp', { set: [80, { range: [8000, 8100] }] }), ACCEPT] }]), ['wan']);
    expect(brief(r.items)).toEqual(['firewall rule tcp 80→router:80', 'firewall rule tcp 8000-8100→router:8000-8100']);
  });

  it('skips negated port matches and rules without a port or protocol', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'input_wan', expr: [dport('tcp', 22, '!='), ACCEPT] },
        { chain: 'input_wan', expr: [{ match: { op: 'in', left: { ct: { key: 'status' } }, right: 'dnat' } }, ACCEPT] },
      ]),
      ['wan'],
    );
    expect(r.items).toEqual([]);
  });

  it('opens every port when a rule names only the protocol', () => {
    const r = parseNftExposure(
      fw4([{ chain: 'input_wan', expr: [{ match: { op: '==', left: { meta: { key: 'l4proto' } }, right: 'tcp' } }, ACCEPT] }]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall rule tcp 1-65535→router:1-65535']);
  });

  it('carries conditions into the chains a rule jumps to, and stops at cycles', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'input_wan', expr: [dport('tcp', 443), { jump: { target: 'custom' } }] },
        { chain: 'custom', expr: [{ jump: { target: 'input_wan' } }] },
        { chain: 'custom', expr: [saddr('198.51.100.7'), ACCEPT] },
      ]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall rule tcp 443→router:443 restricted']);
  });

  it('counts a port as open when one copy of a rule (one per address family) is unrestricted', () => {
    const r = parseNftExposure(
      fw4([
        { chain: 'input_wan', expr: [saddr('198.51.100.7'), dport('tcp', 80), ACCEPT] },
        { chain: 'input_wan', expr: [dport('tcp', 80), ACCEPT] },
      ]),
      ['wan'],
    );
    expect(brief(r.items)).toEqual(['firewall rule tcp 80→router:80']);
  });
});
```

- [ ] **Step 3: 运行测试，确认失败**

Run: `npx jest src/api/services/exposure/nft.test.ts`
Expected: FAIL，`Cannot find module './nft'`。

- [ ] **Step 4: 实现**

`src/api/services/exposure/types.ts`：

```ts
import { parsePortRange } from '../firewall';
import type { UpnpLease } from './upnp';

/** A way in from the internet: a port forward (DNAT), a traffic rule that accepts, or a UPnP mapping. */
export type ExposureKind = 'forward' | 'rule' | 'upnp';
export type ExposureProto = 'tcp' | 'udp';
/** Who opened it: the firewall settings, miniupnpd, or a program with its own nftables table. */
export type ExposureOrigin = 'firewall' | 'upnp' | 'other';
/**
 * consistent: in the settings and in the live ruleset. config-only: in the settings, not live (not applied,
 * or a lease miniupnpd no longer holds). kernel-only: live, not in the settings (another program added it).
 * unchecked: the live ruleset could not be read.
 */
export type ExposureState = 'consistent' | 'config-only' | 'kernel-only' | 'unchecked';

/** One way in, as one side (settings, lease file or live ruleset) states it. */
export interface ExposureItem {
  kind: ExposureKind;
  proto: ExposureProto;
  /** "80" or "8000-8100". */
  extPort: string;
  /** 'router' (the router itself), an address, or a whole zone ('zone:lan', 'zone:*'). */
  target: string;
  /** Port or range on the target: extPort unless remapped. */
  intPort: string;
  /** Only some senders, times or rates get in. */
  restricted: boolean;
  /** uci name, fw4 rule comment or UPnP description. */
  name?: string;
}

export interface KernelItem extends ExposureItem {
  origin: ExposureOrigin;
}

export interface ExposureEntry extends ExposureItem {
  key: string;
  state: ExposureState;
  origin: ExposureOrigin;
  /** One of OpenWrt's default rules (DHCP renewal and the like). */
  builtin: boolean;
  /** The uci section of a port forward or traffic rule, to edit it. */
  section?: string;
  /** A UPnP mapping's lease, to revoke it. */
  lease?: UpnpLease;
}

export interface Exposure {
  /** Worst first: kernel-only, config-only, then the rest. */
  entries: ExposureEntry[];
  /** The live ruleset (fw4 through nft) was read and compared. */
  kernelChecked: boolean;
  /** miniupnpd is enabled in uci, so its leases were read. */
  upnpEnabled: boolean;
}

/** What lines a setting up with the live rule it compiles to. */
export const exposureKey = (i: ExposureItem) => [i.kind, i.proto, i.extPort, i.target, i.intPort].join('|');

const rangeText = (a: number, b: number) => (a === b ? String(a) : `${a}-${b}`);

/** A port or range from uci ("80", "8000-8100", "8000:8100") or nft JSON (80, { range: [8000, 8100] }). */
export function normalizePort(v: unknown): string | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= 65535 ? String(v) : null;
  if (typeof v === 'string') {
    const r = parsePortRange(v.replace(':', '-'));
    return r ? rangeText(r[0], r[1]) : null;
  }
  const range = v && typeof v === 'object' ? (v as { range?: unknown }).range : undefined;
  if (Array.isArray(range) && range.length === 2) {
    const [a, b] = range.map((x) => normalizePort(x));
    return a && b && Number(a) <= Number(b) ? rangeText(Number(a), Number(b)) : null;
  }
  return null;
}
```

`src/api/services/exposure/nft.ts`：

```ts
import { exposureKey, normalizePort, type ExposureKind, type ExposureProto, type KernelItem } from './types';

/**
 * The ways in that the live ruleset (`nft -j -t list ruleset`) opens. fw4: its WAN zone chains (input_,
 * forward_, dstnat_<zone>) and the rules for src '*' in its hook chains. Other tables: only DNAT in nat
 * prerouting chains; an accept in another table's input chain does not get a packet past fw4's own.
 */

type Hook = 'input' | 'forward' | 'dstnat';
const HOOKS: Hook[] = ['input', 'forward', 'dstnat'];
const MAX_DEPTH = 8;
const ALL_PORTS = '1-65535';

type Expr = Record<string, unknown>;
interface Rule {
  expr: Expr[];
  comment?: string;
}
interface Table {
  origin: 'firewall' | 'other';
  chains: Map<string, Rule[]>;
}
/** What a rule, and the rules that jumped to it, ask of a packet. */
interface Conditions {
  protos?: ExposureProto[];
  ports?: string[];
  /** forward: the address it goes to. */
  daddr?: string[];
  restricted: boolean;
  /** Matches an interface (in fw4's hook chains: dispatch to a zone chain). */
  iface: boolean;
  /** Something the walk cannot read as a port being opened. */
  skip: boolean;
}
type Verdict =
  | { kind: 'accept' }
  | { kind: 'jump'; target: string }
  | { kind: 'dnat'; addr: string; port?: string }
  | { kind: 'stop' };

const obj = (v: unknown): Expr | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Expr) : undefined;
const elements = (right: unknown): unknown[] => {
  const set = obj(right)?.set;
  return Array.isArray(set) ? set : [right];
};
function addrText(v: unknown): string | null {
  // "@name": a named set, whose elements -t leaves out.
  if (typeof v === 'string') return v.startsWith('@') ? null : v;
  const p = obj(obj(v)?.prefix);
  return p && typeof p.addr === 'string' && typeof p.len === 'number' ? `${p.addr}/${p.len}` : null;
}

function readMatch(m: Expr, c: Conditions, hook: Hook) {
  const positive = m.op === undefined || m.op === '==' || m.op === 'in';
  const left = obj(m.left);
  const payload = obj(left?.payload);
  const meta = obj(left?.meta);
  if (payload) {
    const protocol = String(payload.protocol);
    const field = String(payload.field);
    if (protocol === 'tcp' || protocol === 'udp' || protocol === 'th') {
      if (protocol !== 'th') c.protos = [protocol];
      if (field !== 'dport') {
        c.restricted = true; // source port, flags
        return;
      }
      const ports = elements(m.right)
        .map(normalizePort)
        .filter((p): p is string => !!p);
      if (!positive || !ports.length) c.skip = true;
      else c.ports = ports;
      return;
    }
    if (protocol === 'ip' || protocol === 'ip6') {
      if (field === 'daddr' && hook === 'forward' && positive) {
        const addrs = elements(m.right)
          .map(addrText)
          .filter((a): a is string => !!a);
        if (addrs.length) {
          c.daddr = addrs;
          return;
        }
      }
      c.restricted = true; // source address, or which of the router's addresses
      return;
    }
    if (protocol === 'ether' || protocol === 'vlan') {
      c.restricted = true;
      return;
    }
    c.skip = true; // icmp, esp, igmp, …: no port
    return;
  }
  if (meta) {
    const key = String(meta.key);
    if (key === 'nfproto') return;
    if (key === 'l4proto') {
      const protos = elements(m.right).filter((p): p is ExposureProto => p === 'tcp' || p === 'udp');
      if (!positive || !protos.length) c.skip = true;
      else c.protos = protos;
      return;
    }
    if (key === 'iifname' || key === 'iif' || key === 'oifname' || key === 'oif') {
      c.iface = true;
      return;
    }
    c.restricted = true; // time of day, marks, …
    return;
  }
  if (obj(left?.ct)) return; // connection state: still a way in
  c.restricted = true; // bit tests (tcp flags) and the like
}

function verdictOf(key: string | undefined, value: unknown): Verdict | undefined {
  if (key === 'accept') return { kind: 'accept' };
  if (key === 'jump' || key === 'goto') return { kind: 'jump', target: String(obj(value)?.target ?? '') };
  if (key === 'dnat') {
    const d = obj(value);
    if (typeof d?.addr !== 'string') return { kind: 'stop' };
    const port = normalizePort(d.port);
    return port ? { kind: 'dnat', addr: d.addr, port } : { kind: 'dnat', addr: d.addr };
  }
  if (['drop', 'reject', 'return', 'queue', 'snat', 'masquerade', 'redirect'].includes(key ?? '')) return { kind: 'stop' };
  return undefined;
}

interface Emit {
  c: Conditions;
  hook: Hook;
  chain: string;
  origin: Table['origin'];
  targets: string[];
  intPort?: string;
  name?: string;
}

function emit(out: KernelItem[], e: Emit) {
  // No port and no protocol: not a port being opened (ct status dnat, loopback, …).
  if (!e.c.protos && !e.c.ports) return;
  const kind: ExposureKind =
    e.hook !== 'dstnat' ? 'rule' : e.origin === 'firewall' && e.chain.startsWith('upnp') ? 'upnp' : 'forward';
  for (const proto of e.c.protos ?? (['tcp', 'udp'] as const)) {
    for (const extPort of e.c.ports ?? [ALL_PORTS]) {
      for (const target of e.targets) {
        out.push({
          kind,
          proto,
          extPort,
          target,
          intPort: e.intPort ?? extPort,
          restricted: e.c.restricted,
          origin: kind === 'upnp' ? 'upnp' : e.origin,
          ...(e.name ? { name: e.name } : {}),
        });
      }
    }
  }
}

function walk(t: Table, chain: string, hook: Hook, inherited: Conditions, path: string[], out: KernelItem[]) {
  if (path.includes(chain) || path.length > MAX_DEPTH) return;
  // fw4's hook chains dispatch to the zone chains (walked on their own) and hold the rules for src '*'.
  const hookChain = t.origin === 'firewall' && path.length === 0 && (HOOKS as string[]).includes(chain);
  for (const rule of t.chains.get(chain) ?? []) {
    const c: Conditions = { ...inherited };
    let verdict: Verdict | undefined;
    for (const e of rule.expr) {
      const [key, value] = Object.entries(e)[0] ?? [];
      if (key === 'match') readMatch(obj(value) ?? {}, c, hook);
      else if (key === 'limit') c.restricted = true;
      else if (key === 'vmap') c.skip = true;
      else verdict = verdictOf(key, value);
      if (verdict || c.skip) break;
    }
    if (!verdict || c.skip || verdict.kind === 'stop' || (hookChain && c.iface)) continue;
    const base = { c, hook, chain, origin: t.origin, name: rule.comment?.replace(/^!fw4: /, '') };
    if (verdict.kind === 'accept') {
      if (hook === 'input') emit(out, { ...base, targets: ['router'] });
      else if (hook === 'forward') emit(out, { ...base, targets: c.daddr ?? ['zone:*'] });
      continue;
    }
    if (verdict.kind === 'dnat') {
      if (hook === 'dstnat') emit(out, { ...base, targets: [verdict.addr], intPort: verdict.port });
      continue;
    }
    const target = verdict.target;
    if (t.origin === 'firewall') {
      const toZone = /^accept_to_(.+)$/.exec(target);
      if (toZone) {
        if (hook === 'forward') emit(out, { ...base, targets: c.daddr ?? [`zone:${toZone[1]}`] });
        continue;
      }
      if (/^accept_from_/.test(target)) {
        if (hook === 'input') emit(out, { ...base, targets: ['router'] });
        continue;
      }
      if (/^(reject|drop)_|^handle_reject$/.test(target)) continue;
    }
    if (hookChain) continue;
    // miniupnpd's filter rules repeat its DNAT rules: only the latter are listed.
    if (target.startsWith('upnp') && hook !== 'dstnat') continue;
    walk(t, target, hook, c, [...path, chain], out);
  }
}

/** fw4 writes some rules once per address family: one unrestricted copy makes the port open. */
function dedupe(items: KernelItem[]): KernelItem[] {
  const byKey = new Map<string, KernelItem>();
  for (const i of items) {
    const key = exposureKey(i);
    const seen = byKey.get(key);
    if (seen) seen.restricted &&= i.restricted;
    else byKey.set(key, { ...i });
  }
  return [...byKey.values()];
}

const none = (): Conditions => ({ restricted: false, iface: false, skip: false });

export function parseNftExposure(json: unknown, wanZones: Iterable<string>): { checked: boolean; items: KernelItem[] } {
  const list = obj(json)?.nftables;
  if (!Array.isArray(list)) return { checked: false, items: [] };
  const tables = new Map<string, Table>();
  const tableOf = (family: unknown, name: unknown) => {
    const id = `${String(family)} ${String(name)}`;
    const existing = tables.get(id);
    if (existing) return existing;
    const t: Table = { origin: id === 'inet fw4' ? 'firewall' : 'other', chains: new Map() };
    tables.set(id, t);
    return t;
  };
  const natChains: { table: Table; chain: string }[] = [];
  for (const o of list) {
    const table = obj(obj(o)?.table);
    const chain = obj(obj(o)?.chain);
    const rule = obj(obj(o)?.rule);
    if (table) tableOf(table.family, table.name);
    if (chain && chain.type === 'nat' && chain.hook === 'prerouting') {
      natChains.push({ table: tableOf(chain.family, chain.table), chain: String(chain.name) });
    }
    if (rule) {
      const t = tableOf(rule.family, rule.table);
      const name = String(rule.chain);
      const rules = t.chains.get(name) ?? [];
      rules.push({
        expr: Array.isArray(rule.expr) ? rule.expr.flatMap((e) => (obj(e) ? [obj(e)!] : [])) : [],
        ...(typeof rule.comment === 'string' ? { comment: rule.comment } : {}),
      });
      t.chains.set(name, rules);
    }
  }
  const fw4 = tables.get('inet fw4');
  if (!fw4) return { checked: false, items: [] };
  const out: KernelItem[] = [];
  for (const hook of HOOKS) walk(fw4, hook, hook, none(), [], out);
  for (const zone of wanZones) for (const hook of HOOKS) walk(fw4, `${hook}_${zone}`, hook, none(), [], out);
  for (const n of natChains) if (n.table !== fw4) walk(n.table, n.chain, 'dstnat', none(), [], out);
  return { checked: true, items: dedupe(out) };
}
```

- [ ] **Step 5: 运行测试，确认通过**

Run: `npx jest src/api/services/exposure/nft.test.ts`
Expected: PASS（7 个用例）。

- [ ] **Step 6: 提交**

```bash
git add src/api/services/exposure/types.ts src/api/services/exposure/nft.ts src/api/services/exposure/nft.test.ts test/fixtures/handmade/nft-ruleset-fw4.json
git commit -m "feat(exposure): read the ways in from the live nftables ruleset"
```

---

### Task 3: 配置侧、合并和 `getExposure`

**Files:**
- Modify: `src/api/services/firewall.ts`（`getFirewall` 之后加 `wanZoneNames`）
- Modify: `src/features/security-audit/audit.ts:1-2,67-70`（改为从 firewall 导入 `wanZoneNames`，删掉本地定义）
- Create: `src/api/services/exposure/index.ts`
- Create: `src/api/services/exposure/exposure.test.ts`

**Interfaces:**
- Consumes: `parseNftExposure`、`exposureKey`、`normalizePort`、全部类型（Task 2）；`readUpnpLeases`、`upnpLeaseFile`、`UpnpLease`（Task 1）；`getFirewall`、`Firewall`（firewall.ts）；`exec`（proxy/types）；`uci.get`。
- Produces:
  - `export const wanZoneNames: (fw: Firewall) => Set<string>`（移到 `src/api/services/firewall.ts`）
  - `export const NFT = '/usr/sbin/nft'`
  - `export type ConfigItem = ExposureItem & { section: string }`
  - `export function configExposure(fw: Firewall): ConfigItem[]`
  - `export function mergeExposure(config: ConfigItem[], leases: UpnpLease[], kernel: KernelItem[] | null): ExposureEntry[]`
  - `export interface ExposureInputs { firewall?: Firewall; upnpd?: UciSection[] | null }`
  - `export async function getExposure(conn: RouterConnection, known?: ExposureInputs): Promise<Exposure>`
  - 并 `export *` 出 `./types`、`./upnp`，`export { parseNftExposure }`：后续任务一律从 `@/api/services/exposure` 导入。

- [ ] **Step 1: 移动 `wanZoneNames`**

`src/api/services/firewall.ts`，在 `getFirewall` 之后加：

```ts
/** Zones that face the internet: masquerading ones, and the one named wan. */
export const wanZoneNames = (fw: Firewall) =>
  new Set(fw.zones.filter((z) => z.masq || z.name === 'wan').map((z) => z.name));
```

`src/features/security-audit/audit.ts`：第 2 行改为

```ts
import { parsePortRange, wanZoneNames, type Firewall, type FirewallZone, type TrafficRule } from '@/api/services/firewall';
```

删掉原来的

```ts
/** Zones that face the internet: masquerading ones, and the one named wan. */
export const wanZoneNames = (fw: Firewall) =>
  new Set(fw.zones.filter((z) => z.masq || z.name === 'wan').map((z) => z.name));
```

（没有别的文件从 `audit.ts` 导入它。）

Run: `npx jest src/features/security-audit src/api/services/firewall.test.ts`
Expected: PASS。

- [ ] **Step 2: 写失败的测试**

`src/api/services/exposure/exposure.test.ts`：

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FixtureConnection, ok } from '../../../../test/fixture-connection';
import type { UciSection } from '../../uci';
import { parseFirewall } from '../firewall';
import { configExposure, getExposure, type ExposureEntry } from './index';

const RULESET = readFileSync(join(__dirname, '../../../../test/fixtures/handmade/nft-ruleset-fw4.json'), 'utf8');
const LEASE_FILE = '/var/run/miniupnpd.leases';
const LEASES = 'UDP:3074:192.0.2.30:3074:1800003600:Steam Deck\nTCP:9000:192.0.2.31:9000:0:Media:Server\n';

const sec = (name: string, type: string, index: number, values: Record<string, string | string[]>): UciSection => ({
  '.name': name,
  '.type': type,
  '.anonymous': true,
  '.index': index,
  ...values,
});
/** The settings the fixture's fw4 table was compiled from, plus Old-Camera, which the live ruleset lacks. */
const FIREWALL: Record<string, UciSection> = Object.fromEntries(
  [
    sec('lan', 'zone', 0, { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }),
    sec('wan', 'zone', 1, { name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', mtu_fix: '1' }),
    sec('r1', 'rule', 2, { name: 'Allow-DHCP-Renew', src: 'wan', proto: 'udp', dest_port: '68', target: 'ACCEPT', family: 'ipv4' }),
    sec('r2', 'rule', 3, { name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT' }),
    sec('r3', 'rule', 4, { name: 'Allow-DHCPv6', src: 'wan', proto: 'udp', dest_port: '546', family: 'ipv6', target: 'ACCEPT' }),
    sec('r4', 'rule', 5, { name: 'Allow-ISAKMP', src: 'wan', dest: 'lan', proto: 'udp', dest_port: '500', target: 'ACCEPT' }),
    sec('r5', 'rule', 6, { name: 'Allow-SSH-Office', src: 'wan', proto: 'tcp', dest_port: '22', src_ip: '198.51.100.0/24', target: 'ACCEPT' }),
    sec('r6', 'rule', 7, { name: 'Allow-Web-Any', src: '*', proto: 'tcp', dest_port: '8080', target: 'ACCEPT' }),
    sec('r7', 'rule', 8, { name: 'Old-FTP', src: 'wan', proto: 'tcp', dest_port: '21', target: 'ACCEPT', enabled: '0' }),
    sec('f1', 'redirect', 9, { name: 'NAS-HTTPS', src: 'wan', proto: 'tcp', src_dport: '8443', dest: 'lan', dest_ip: '192.0.2.20', dest_port: '443', target: 'DNAT' }),
    sec('f2', 'redirect', 10, { name: 'Game-Server', src: 'wan', src_dport: '27015', dest: 'lan', dest_ip: '192.0.2.30', target: 'DNAT' }),
    sec('f3', 'redirect', 11, { name: 'Old-Camera', src: 'wan', proto: 'tcp', src_dport: '8554', dest: 'lan', dest_ip: '192.0.2.40', dest_port: '554', target: 'DNAT' }),
  ].map((s) => [s['.name'], s]),
);
const upnpd = (enabled: string): Record<string, UciSection> => ({
  config: { '.name': 'config', '.type': 'upnpd', enabled, upnp_lease_file: LEASE_FILE },
});

function router(o: { upnp?: boolean; nft?: boolean } = {}) {
  const conn = new FixtureConnection('none')
    .override('uci.get.firewall', ok({ values: FIREWALL }))
    .override('uci.get.upnpd', ok({ values: upnpd(o.upnp === false ? '0' : '1') }))
    .override('file.read', ok({ data: LEASES }));
  if (o.nft !== false) conn.onCgiExec((argv) => (argv[0] === '/usr/sbin/nft' ? RULESET : ''));
  return conn;
}

const brief = (entries: ExposureEntry[]) =>
  entries.map(
    (e) =>
      `${e.state} ${e.origin} ${e.kind} ${e.proto} ${e.extPort}→${e.target}:${e.intPort}` +
      `${e.restricted ? ' restricted' : ''}${e.builtin ? ' builtin' : ''}`,
  );

describe('configExposure', () => {
  it('lists the enabled WAN port forwards and accepting rules, one per protocol, port and target', () => {
    const items = configExposure(parseFirewall(FIREWALL));
    expect(
      items.map((i) => `${i.kind} ${i.proto} ${i.extPort}→${i.target}:${i.intPort}${i.restricted ? ' restricted' : ''} [${i.section}]`),
    ).toEqual([
      'forward tcp 8443→192.0.2.20:443 [f1]',
      'forward tcp 27015→192.0.2.30:27015 [f2]',
      'forward udp 27015→192.0.2.30:27015 [f2]',
      'forward tcp 8554→192.0.2.40:554 [f3]',
      'rule udp 68→router:68 [r1]',
      'rule udp 546→router:546 [r3]',
      'rule udp 500→zone:lan:500 [r4]',
      'rule tcp 22→router:22 restricted [r5]',
      'rule tcp 8080→router:8080 [r6]',
    ]);
  });
});

describe('getExposure', () => {
  it('lines the settings and leases up with the live ruleset, worst first', async () => {
    const conn = router();
    const e = await getExposure(conn);
    expect(e).toMatchObject({ kernelChecked: true, upnpEnabled: true });
    expect(brief(e.entries)).toEqual([
      'kernel-only other forward tcp 51413→192.0.2.20:51413',
      'kernel-only upnp upnp tcp 6881→192.0.2.50:6881',
      'kernel-only firewall rule tcp 2222→router:2222',
      'config-only firewall forward tcp 8554→192.0.2.40:554',
      'config-only upnp upnp tcp 9000→192.0.2.31:9000',
      'consistent firewall forward tcp 8443→192.0.2.20:443',
      'consistent firewall forward tcp 27015→192.0.2.30:27015',
      'consistent firewall forward udp 27015→192.0.2.30:27015',
      'consistent upnp upnp udp 3074→192.0.2.30:3074',
      'consistent firewall rule tcp 22→router:22 restricted',
      'consistent firewall rule udp 68→router:68 builtin',
      'consistent firewall rule udp 500→zone:lan:500 builtin',
      'consistent firewall rule udp 546→router:546 builtin',
      'consistent firewall rule tcp 8080→router:8080',
    ]);
    expect(e.entries.find((x) => x.extPort === '8443')).toMatchObject({ name: 'NAS-HTTPS', section: 'f1' });
    expect(e.entries.find((x) => x.extPort === '3074')).toMatchObject({
      name: 'Steam Deck',
      lease: { file: LEASE_FILE, line: 1 },
    });
    expect(conn.execs).toEqual([['/usr/sbin/nft', '-j', '-t', 'list', 'ruleset']]);
  });

  it('only lists the settings when nft cannot be run (fw3, or no permission)', async () => {
    const e = await getExposure(router({ nft: false }));
    expect(e.kernelChecked).toBe(false);
    expect(e.entries).toHaveLength(11);
    expect(new Set(e.entries.map((x) => x.state))).toEqual(new Set(['unchecked']));
  });

  it('runs nft through file exec where there is no cgi-exec', async () => {
    const conn = Object.assign(router({ nft: false }), { cgiExec: undefined }).override(
      'file.exec',
      ok({ code: 0, stdout: RULESET }),
    );
    const e = await getExposure(conn);
    expect(e.kernelChecked).toBe(true);
    expect(conn.calls.find((c) => c.object === 'file' && c.method === 'exec')?.params).toEqual({
      command: '/usr/sbin/nft',
      params: ['-j', '-t', 'list', 'ruleset'],
    });
  });

  it('does not read leases while UPnP is off', async () => {
    const conn = router({ upnp: false });
    const e = await getExposure(conn);
    expect(e.upnpEnabled).toBe(false);
    expect(conn.calls.some((c) => c.object === 'file' && c.method === 'read')).toBe(false);
    expect(e.entries.filter((x) => x.lease)).toEqual([]);
  });

  it('reuses settings the caller already read', async () => {
    const conn = router();
    await getExposure(conn, { firewall: parseFirewall(FIREWALL), upnpd: Object.values(upnpd('1')) });
    expect(conn.calls.some((c) => c.object === 'uci')).toBe(false);
  });
});
```

- [ ] **Step 3: 运行测试，确认失败**

Run: `npx jest src/api/services/exposure/exposure.test.ts`
Expected: FAIL，`Cannot find module './index'`。

- [ ] **Step 4: 实现**

`src/api/services/exposure/index.ts`：

```ts
import type { RouterConnection } from '../../connection/types';
import { uci, type UciSection } from '../../uci';
import { getFirewall, wanZoneNames, type Firewall } from '../firewall';
import { exec } from '../proxy/types';
import { parseNftExposure } from './nft';
import {
  exposureKey,
  normalizePort,
  type Exposure,
  type ExposureEntry,
  type ExposureItem,
  type ExposureKind,
  type ExposureOrigin,
  type ExposureProto,
  type ExposureState,
  type KernelItem,
} from './types';
import { readUpnpLeases, upnpLeaseFile, type UpnpLease } from './upnp';

export * from './types';
export * from './upnp';
export { parseNftExposure } from './nft';

/** cgi-io runs argv[0] with execv: older versions do not search PATH. */
export const NFT = '/usr/sbin/nft';
/** -t leaves out set elements, which can run into megabytes (banIP, adblock). */
const NFT_ARGS = ['-j', '-t', 'list', 'ruleset'];

/** Options that only let some senders, times or rates through. */
const RESTRICTING = new Set([
  'src_ip',
  'src_mac',
  'src_port',
  'src_dip',
  'ipset',
  'limit',
  'limit_burst',
  'extra',
  'mark',
  'helper',
  'start_time',
  'stop_time',
  'start_date',
  'stop_date',
  'weekdays',
  'monthdays',
]);
const restrictedBy = (extra: string[]) => extra.some((k) => RESTRICTING.has(k));

function protosOf(list: string[]): ExposureProto[] {
  const out = new Set<ExposureProto>();
  for (const p of list) {
    if (p === 'tcp' || p === 'tcpudp') out.add('tcp');
    if (p === 'udp' || p === 'tcpudp') out.add('udp');
  }
  return [...out];
}

export type ConfigItem = ExposureItem & { section: string };

/** The ways in the firewall settings open: enabled WAN (or '*') port forwards and ACCEPT rules with tcp/udp. */
export function configExposure(fw: Firewall): ConfigItem[] {
  const wan = wanZoneNames(fw);
  const fromWan = (src: string | undefined) => src === '*' || (!!src && wan.has(src));
  const out: ConfigItem[] = [];
  for (const f of fw.forwards) {
    const ext = normalizePort(f.externalPort);
    if (!f.enabled || !fromWan(f.srcZone) || !ext) continue;
    const int = (f.internalPort && normalizePort(f.internalPort)) || ext;
    for (const proto of protosOf(f.protocols)) {
      out.push({
        kind: 'forward',
        proto,
        extPort: ext,
        target: f.internalIp,
        intPort: int,
        restricted: restrictedBy(f.extra),
        section: f.section,
        ...(f.name ? { name: f.name } : {}),
      });
    }
  }
  for (const r of fw.rules) {
    if (!r.enabled || r.managed || !fromWan(r.src) || r.target !== 'ACCEPT') continue;
    const ports = r.destPort ? r.destPort.split(/\s+/).map(normalizePort) : ['1-65535'];
    const targets = r.dest === undefined ? ['router'] : r.destIp.length ? r.destIp : [`zone:${r.dest}`];
    // To the router, dest_ip picks which of its addresses.
    const restricted = r.srcIp.length > 0 || restrictedBy(r.extra) || (r.dest === undefined && r.destIp.length > 0);
    for (const proto of protosOf(r.protocols)) {
      for (const port of ports) {
        if (!port) continue;
        for (const target of targets) {
          out.push({
            kind: 'rule',
            proto,
            extPort: port,
            target,
            intPort: port,
            restricted,
            section: r.section,
            ...(r.name ? { name: r.name } : {}),
          });
        }
      }
    }
  }
  return out;
}

/** OpenWrt's default WAN rules that open a port: listed apart, never warned about. */
const BUILTIN: Record<string, string> = {
  'Allow-DHCP-Renew': 'udp|68',
  'Allow-DHCPv6': 'udp|546',
  'Allow-ISAKMP': 'udp|500',
};
const isBuiltin = (e: ExposureItem) => e.kind === 'rule' && !!e.name && BUILTIN[e.name] === `${e.proto}|${e.extPort}`;

const STATE_ORDER: Record<ExposureState, number> = { 'kernel-only': 0, 'config-only': 1, consistent: 2, unchecked: 2 };
const KIND_ORDER: Record<ExposureKind, number> = { forward: 0, upnp: 1, rule: 2 };
const firstPort = (p: string) => Number(p.split('-')[0]);
const byAttention = (a: ExposureEntry, b: ExposureEntry) =>
  STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
  KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
  firstPort(a.extPort) - firstPort(b.extPort) ||
  a.proto.localeCompare(b.proto);

/** Settings and leases against the live ruleset (null: it could not be read). */
export function mergeExposure(config: ConfigItem[], leases: UpnpLease[], kernel: KernelItem[] | null): ExposureEntry[] {
  const live = new Map((kernel ?? []).map((k) => [exposureKey(k), k]));
  const entries = new Map<string, ExposureEntry>();
  const add = (item: ExposureItem, origin: ExposureOrigin, extra: Partial<ExposureEntry>) => {
    const key = exposureKey(item);
    if (entries.has(key)) return;
    const k = live.get(key);
    const name = item.name ?? k?.name;
    entries.set(key, {
      ...item,
      ...(name ? { name } : {}),
      key,
      origin,
      restricted: item.restricted || (k?.restricted ?? false),
      state: kernel === null ? 'unchecked' : k ? 'consistent' : 'config-only',
      builtin: false,
      ...extra,
    });
  };
  for (const { section, ...item } of config) add(item, 'firewall', { section });
  for (const l of leases) {
    add(
      {
        kind: 'upnp',
        proto: l.proto,
        extPort: String(l.extPort),
        target: l.ip,
        intPort: String(l.intPort),
        restricted: false,
        ...(l.description ? { name: l.description } : {}),
      },
      'upnp',
      { lease: l },
    );
  }
  for (const [key, { origin, ...item }] of live) {
    if (!entries.has(key)) entries.set(key, { ...item, key, origin, state: 'kernel-only', builtin: false });
  }
  return [...entries.values()].map((e) => ({ ...e, builtin: isBuiltin(e) })).sort(byAttention);
}

/** `nft -j` output, or null: fw3 (no nft), no permission, or nft failed (cgi-exec then answers with error text). */
async function readNftRuleset(conn: RouterConnection): Promise<unknown> {
  try {
    const text = conn.cgiExec
      ? await conn.cgiExec([NFT, ...NFT_ARGS], { timeoutMs: 20_000 })
      : (await exec(conn, NFT, NFT_ARGS, 20_000)).stdout;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** What the caller already read (the security checkup reads firewall and upnpd anyway). */
export interface ExposureInputs {
  firewall?: Firewall;
  /** upnpd's sections; null: upnpd is not installed. */
  upnpd?: UciSection[] | null;
}

/** Every way in from the internet: settings, UPnP leases and the live ruleset, lined up. Read-only. */
export async function getExposure(conn: RouterConnection, known: ExposureInputs = {}): Promise<Exposure> {
  const [firewall, upnpd] = await Promise.all([
    known.firewall ?? getFirewall(conn),
    known.upnpd !== undefined
      ? known.upnpd
      : uci
          .get(conn, 'upnpd')
          .then((v) => Object.values(v))
          .catch(() => null),
  ]);
  const upnpEnabled = !!upnpd?.some((s) => s['.type'] === 'upnpd' && s.enabled === '1');
  const [ruleset, leases] = await Promise.all([
    readNftRuleset(conn),
    upnpEnabled && upnpd ? readUpnpLeases(conn, upnpLeaseFile(upnpd)).catch(() => []) : Promise.resolve([]),
  ]);
  const kernel = ruleset === null ? null : parseNftExposure(ruleset, wanZoneNames(firewall));
  const checked = !!kernel?.checked;
  return {
    entries: mergeExposure(configExposure(firewall), leases, checked ? kernel!.items : null),
    kernelChecked: checked,
    upnpEnabled,
  };
}
```

- [ ] **Step 5: 运行测试，确认通过**

Run: `npx jest src/api/services/exposure src/features/security-audit`
Expected: PASS。

- [ ] **Step 6: 类型检查**

Run: `npm run typecheck`
Expected: 无错误。

- [ ] **Step 7: 提交**

```bash
git add src/api/services/firewall.ts src/features/security-audit/audit.ts src/api/services/exposure/index.ts src/api/services/exposure/exposure.test.ts
git commit -m "feat(exposure): line the firewall settings and UPnP leases up with the live ruleset"
```

---

### Task 4: 演示模式

**Files:**
- Create: `src/api/connection/demo/exposure.ts`
- Create: `src/api/connection/demo/exposure.contract.test.ts`
- Modify: `src/api/connection/demo/state.ts`（`DemoState` 加 `upnpLeases`，`createDemoState` 填上）
- Modify: `src/api/connection/demo/handlers.ts`（`file.read` 认租约文件，接入 `exposureHandlers`）
- Modify: `src/api/connection/demo/connection.ts`（`cgiExec` 认 nft，新增 `cgiRead`）

**Interfaces:**
- Consumes: `getExposure`、`revokeUpnp`、`NFT`（`@/api/services/exposure`，demo 里用相对路径 `../../services/exposure`）；`stageAndApply`、`uci`。
- Produces:
  - `DemoState.upnpLeases: string[]`（miniupnpd 租约文件的各行）
  - `export const DEMO_LEASE_FILE`、`export function createDemoUpnpLeases(devices: DemoDevice[], nowMs: number): string[]`、`export const demoLeaseFile: (s: DemoState) => string`、`export function demoNftRuleset(s: DemoState): string`、`export const exposureHandlers: Record<string, Handler>`
  - `DemoConnection.cgiRead(path): Promise<string>`

演示内容：端口转发 NAS-HTTPS（已有）、UPnP 映射 `UDP 3074 → Nintendo-Switch`（"Switch Online"）、`kernel-only`：NAS 上 BitTorrent 客户端自己加的 `ip transmission` 表 DNAT `TCP 51413`。

- [ ] **Step 1: 写失败的契约测试**

`src/api/connection/demo/exposure.contract.test.ts`：

```ts
/**
 * Contract for the security checkup's exposure list (homelab B): the demo router must answer every call
 * getExposure and revokeUpnp make, and its live ruleset must follow its firewall settings.
 */
import { getExposure, revokeUpnp, type ExposureEntry } from '../../services/exposure';
import { serviceAction } from '../../services/services';
import { stageAndApply, uci } from '../../uci';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const demo = () => new DemoConnection(2026, () => NOW, 0);
const brief = (entries: ExposureEntry[]) =>
  entries.filter((e) => !e.builtin).map((e) => `${e.state} ${e.origin} ${e.kind} ${e.proto} ${e.extPort}`);

describe('demo router: exposure', () => {
  it('has a port forward, a UPnP mapping and a DNAT rule another program added', async () => {
    const e = await getExposure(demo());
    expect(e).toMatchObject({ kernelChecked: true, upnpEnabled: true });
    expect(brief(e.entries)).toEqual([
      'kernel-only other forward tcp 51413',
      'consistent firewall forward tcp 8443',
      'consistent firewall forward udp 8443',
      'consistent upnp upnp udp 3074',
      'consistent firewall rule udp 51820',
    ]);
    // Allow-DHCP-Renew
    expect(e.entries.filter((x) => x.builtin)).toHaveLength(1);
    expect(e.entries.find((x) => x.origin === 'upnp')).toMatchObject({
      name: 'Switch Online',
      lease: { file: '/var/run/miniupnpd.leases', line: 1 },
    });
  });

  it('revokes the UPnP mapping through luci-app-upnp', async () => {
    const conn = demo();
    const upnp = (await getExposure(conn)).entries.find((x) => x.origin === 'upnp')!;
    await revokeUpnp(conn, upnp.lease!);
    expect((await getExposure(conn)).entries.some((x) => x.origin === 'upnp')).toBe(false);
  });

  it('follows firewall edits: a new port forward is live at once', async () => {
    const conn = demo();
    await stageAndApply(
      conn,
      [
        uci.add('firewall', 'redirect', {
          name: 'Camera',
          src: 'wan',
          proto: 'tcp',
          src_dport: '8554',
          dest: 'lan',
          dest_ip: '192.0.2.109',
          dest_port: '554',
          target: 'DNAT',
        }),
      ],
      { mode: 'direct' },
    );
    expect((await getExposure(conn)).entries.find((x) => x.name === 'Camera')).toMatchObject({
      state: 'consistent',
      section: expect.any(String),
    });
  });

  it('lists no UPnP mappings once UPnP is off', async () => {
    const conn = demo();
    await stageAndApply(conn, [uci.set('upnpd', 'config', { enabled: '0' })], { mode: 'direct' });
    await serviceAction(conn, 'miniupnpd', 'stop');
    const e = await getExposure(conn);
    expect(e.upnpEnabled).toBe(false);
    expect(e.entries.some((x) => x.kind === 'upnp')).toBe(false);
  });

  it('serves files through cgi-download like file read', async () => {
    await expect(demo().cgiRead('/var/run/miniupnpd.leases')).resolves.toMatch(/^UDP:3074:[\d.]+:3074:\d+:Switch Online\n$/);
    await expect(demo().cgiRead('/etc/shadow')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `npx jest src/api/connection/demo/exposure.contract.test.ts`
Expected: FAIL（`kernelChecked` 为 false：演示的 `cgiExec` 拒绝 nft；`cgiRead` 不存在）。

- [ ] **Step 3: 演示数据和规则集**

`src/api/connection/demo/exposure.ts`：

```ts
import type { UciSection } from '../../uci';
import type { DemoDevice, DemoState } from './state';

/**
 * The security checkup's exposure list on the demo router: miniupnpd's lease file, the live ruleset as fw4
 * would compile the demo's firewall settings (so edits show up at once), miniupnpd's chains, and the table
 * a BitTorrent client on the NAS added for itself (the one way in the settings don't know).
 */

type Handler = (state: DemoState, params: Record<string, unknown>, now: number) => unknown;
type Expr = Record<string, unknown>;

/** upnpd's lease file (the package default). */
export const DEMO_LEASE_FILE = '/var/run/miniupnpd.leases';
const WAN_DEVICE = 'pppoe-wan';
/** The console opened its online-play port through UPnP. */
const UPNP_HOST = 'Nintendo-Switch';
const TORRENT_HOST = 'NAS';
const TORRENT_PORT = 51413;

export function createDemoUpnpLeases(devices: DemoDevice[], nowMs: number): string[] {
  const host = devices.find((d) => d.hostname === UPNP_HOST)!;
  return [`UDP:3074:${host.ip}:3074:${Math.floor(nowMs / 1000) + 3 * 3600}:Switch Online`];
}

export const demoLeaseFile = (s: DemoState) => `${s.upnpLeases.join('\n')}\n`;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const words = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).flatMap((x) => String(x).split(/\s+/)).filter(Boolean);
/** fw4's protocols for a section; only tcp and udp open ports. */
function protocols(v: unknown): string[] {
  const list = words(v).length ? words(v) : ['tcp', 'udp'];
  return [...new Set(list.flatMap((p) => (p === 'tcpudp' ? ['tcp', 'udp'] : p === 'tcp' || p === 'udp' ? [p] : [])))];
}
const match = (left: unknown, right: unknown, op = '=='): Expr => ({ match: { op, left, right } });
const payload = (protocol: string, field: string) => ({ payload: { protocol, field } });
const meta = (key: string) => ({ meta: { key } });
const COUNTER: Expr = { counter: { packets: 0, bytes: 0 } };
const ACCEPT: Expr = { accept: null };
function portValue(port: string): number | { range: number[] } {
  const [a, b] = port.replace(':', '-').split('-').map(Number);
  return b === undefined ? a : { range: [a, b] };
}
function portMatch(protos: string[], port: string): Expr[] {
  return protos.length === 1
    ? [match(payload(protos[0], 'dport'), portValue(port))]
    : [match(meta('l4proto'), { set: protos }), match(payload('th', 'dport'), portValue(port))];
}
const addrMatch = (field: 'saddr' | 'daddr', list: string[]): Expr[] =>
  list.length ? [match(payload('ip', field), list.length === 1 ? list[0] : { set: list })] : [];
const upnpActive = (s: DemoState) => s.uci.upnpd?.config?.enabled === '1' && !!s.services.miniupnpd?.running;

/** What `nft -j -t list ruleset` prints on the demo router. */
export function demoNftRuleset(s: DemoState): string {
  const out: unknown[] = [
    { metainfo: { version: '1.1.1', release_name: 'Commodore Bullmoose #2', json_schema_version: 1 } },
  ];
  let handle = 1;
  const table = (family: string, name: string) => out.push({ table: { family, name, handle: handle++ } });
  const chain = (family: string, t: string, name: string, base: Expr = {}) =>
    out.push({ chain: { family, table: t, name, handle: handle++, ...base } });
  const rule = (family: string, t: string, c: string, expr: Expr[], comment?: string) =>
    out.push({ rule: { family, table: t, chain: c, handle: handle++, expr, ...(comment ? { comment } : {}) } });
  const fw = (c: string, expr: Expr[], comment?: string) => rule('inet', 'fw4', c, expr, comment);

  const sections: UciSection[] = Object.values(s.uci.firewall ?? {}).filter((x) => x.enabled !== '0');
  const of = (type: string) => sections.filter((x) => x['.type'] === type);
  const wan = of('zone')
    .filter((z) => z.masq === '1' || z.name === 'wan')
    .map((z) => str(z.name));
  const upnp = upnpActive(s);
  const HOOK_CHAINS = ['input', 'forward', 'dstnat'];

  table('inet', 'fw4');
  chain('inet', 'fw4', 'input', { type: 'filter', hook: 'input', prio: 0, policy: 'drop' });
  chain('inet', 'fw4', 'forward', { type: 'filter', hook: 'forward', prio: 0, policy: 'drop' });
  chain('inet', 'fw4', 'dstnat', { type: 'nat', hook: 'prerouting', prio: -100, policy: 'accept' });
  for (const z of wan) for (const c of HOOK_CHAINS) chain('inet', 'fw4', `${c}_${z}`);
  if (upnp) {
    chain('inet', 'fw4', 'upnp_forward');
    chain('inet', 'fw4', 'upnp_prerouting');
  }

  fw('input', [match(meta('iifname'), 'lo'), COUNTER, ACCEPT], '!fw4: Accept traffic from loopback');
  for (const z of wan) {
    for (const c of HOOK_CHAINS) {
      fw(c, [match(meta('iifname'), WAN_DEVICE), { jump: { target: `${c}_${z}` } }], `!fw4: Handle ${z} IPv4/IPv6 ${c} traffic`);
    }
  }
  for (const r of of('rule')) {
    const src = str(r.src);
    const protos = protocols(r.proto);
    if ((src !== '*' && !wan.includes(src)) || str(r.target).toUpperCase() !== 'ACCEPT' || !protos.length) continue;
    const dest = str(r.dest);
    const hook = dest ? 'forward' : 'input';
    const target = src === '*' ? hook : `${hook}_${src}`;
    const verdict: Expr = dest && dest !== '*' ? { jump: { target: `accept_to_${dest}` } } : ACCEPT;
    const conditions = [...addrMatch('saddr', words(r.src_ip)), ...addrMatch('daddr', words(r.dest_ip))];
    const comment = `!fw4: ${str(r.name) || r['.name']}`;
    const ports = words(r.dest_port);
    if (!ports.length) {
      fw(target, [...conditions, match(meta('l4proto'), protos.length === 1 ? protos[0] : { set: protos }), COUNTER, verdict], comment);
    }
    for (const port of ports) fw(target, [...conditions, ...portMatch(protos, port), COUNTER, verdict], comment);
  }
  for (const f of of('redirect')) {
    const src = str(f.src);
    const protos = protocols(f.proto);
    const ext = str(f.src_dport);
    if ((str(f.target) || 'DNAT').toUpperCase() !== 'DNAT' || !wan.includes(src) || !protos.length || !ext) continue;
    const internal = str(f.dest_port);
    const dnat = { dnat: { family: 'ip', addr: str(f.dest_ip), ...(internal ? { port: portValue(internal) } : {}) } };
    fw(`dstnat_${src}`, [match(meta('nfproto'), 'ipv4'), ...portMatch(protos, ext), COUNTER, dnat], `!fw4: ${str(f.name) || f['.name']}`);
  }
  for (const z of wan) {
    fw(`input_${z}`, [{ jump: { target: `reject_from_${z}` } }]);
    fw(`forward_${z}`, [match({ ct: { key: 'status' } }, 'dnat', 'in'), COUNTER, ACCEPT], '!fw4: Accept port forwards');
    if (upnp) {
      fw(`forward_${z}`, [{ jump: { target: 'upnp_forward' } }]);
      fw(`dstnat_${z}`, [{ jump: { target: 'upnp_prerouting' } }]);
    }
  }
  if (upnp) {
    for (const line of s.upnpLeases) {
      const [proto, ext, ip, internal] = line.split(':');
      const p = proto.toLowerCase();
      fw('upnp_prerouting', [
        match(meta('iifname'), WAN_DEVICE),
        match(payload(p, 'dport'), Number(ext)),
        { dnat: { family: 'ip', addr: ip, port: Number(internal) } },
      ]);
      fw('upnp_forward', [
        match(meta('iifname'), WAN_DEVICE),
        match(payload('ip', 'daddr'), ip),
        match(payload(p, 'dport'), Number(internal)),
        ACCEPT,
      ]);
    }
  }
  const nas = s.devices.find((d) => d.hostname === TORRENT_HOST)!;
  table('ip', 'transmission');
  chain('ip', 'transmission', 'prerouting', { type: 'nat', hook: 'prerouting', prio: -90, policy: 'accept' });
  rule('ip', 'transmission', 'prerouting', [
    match(meta('iifname'), WAN_DEVICE),
    match(payload('tcp', 'dport'), TORRENT_PORT),
    { dnat: { addr: nas.ip, port: TORRENT_PORT } },
  ]);
  return JSON.stringify({ nftables: out });
}

export const exposureHandlers: Record<string, Handler> = {
  // luci-app-upnp: drops that line of the lease file and restarts miniupnpd.
  'luci.upnp.delete_rule': (s, p) => {
    const line = Number(p.token);
    if (!Number.isInteger(line) || line < 1) return { result: 'Bad request' };
    s.upnpLeases.splice(line - 1, 1);
    return { result: 'OK' };
  },
};
```

- [ ] **Step 4: 接入演示状态和处理函数**

`src/api/connection/demo/state.ts`：

1. 导入区加 `import { createDemoUpnpLeases } from './exposure';`（按字母序放在 `./diag` 之后）。
2. `DemoState` 接口最后一个字段 `remote: DemoRemote;` 之后加：

```ts
  /** Lines of miniupnpd's lease file: the UPnP mappings LAN devices opened. */
  upnpLeases: string[];
```

3. `createDemoState` 的返回对象里，`remote: createDemoRemote(),` 之后加：

```ts
    upnpLeases: createDemoUpnpLeases(devices, now),
```

`src/api/connection/demo/handlers.ts`：

1. 导入区加 `import { DEMO_LEASE_FILE, demoLeaseFile, exposureHandlers } from './exposure';`（放在 `./diag` 那行之后）。
2. `file.read` 处理函数末尾的

```ts
              : p.path === '/proc/stat'
                ? { data: demoProcStat(s.resources) }
                : notFound('file.read'),
```

改为

```ts
              : p.path === '/proc/stat'
                ? { data: demoProcStat(s.resources) }
                : p.path === DEMO_LEASE_FILE && s.upnpLeases.length
                  ? { data: demoLeaseFile(s) }
                  : notFound('file.read'),
```

3. `handlers` 里 `...addonHandlers,` 之后加一行 `...exposureHandlers,`。

`src/api/connection/demo/connection.ts`：

1. 导入区加 `import { NFT } from '../../services/exposure';` 和 `import { demoNftRuleset } from './exposure';`。
2. 把

```ts
  /** The only command the app runs through cgi-exec is LuCI's package helper. */
  async cgiExec(argv: string[]): Promise<string> {
    if (this.cgiLatencyMs) await new Promise((resolve) => setTimeout(resolve, this.cgiLatencyMs));
```

改为

```ts
  /** The app runs LuCI's package helper and nft (the security checkup) through cgi-exec. */
  async cgiExec(argv: string[]): Promise<string> {
    // Listing the ruleset is instant on a router; only package installs take a while.
    if (argv[0] === NFT) {
      this.checkReboot(this.clock());
      return demoNftRuleset(this.state);
    }
    if (this.cgiLatencyMs) await new Promise((resolve) => setTimeout(resolve, this.cgiLatencyMs));
```

3. 在 `cgiExec` 方法之后加：

```ts
  /** Files the app reads through cgi-download: served like `file read`. */
  async cgiRead(path: string): Promise<string> {
    const [r] = await this.batch([{ object: 'file', method: 'read', params: { path } }]);
    if (!r.ok) throw r.error;
    return String((r.data as { data?: unknown }).data ?? '');
  }
```

- [ ] **Step 5: 运行测试，确认通过**

Run: `npx jest src/api/connection/demo src/api/services/adblock.test.ts`
Expected: 新契约测试 PASS；其余演示测试不受影响。

- [ ] **Step 6: 提交**

```bash
git add src/api/connection/demo/exposure.ts src/api/connection/demo/exposure.contract.test.ts src/api/connection/demo/state.ts src/api/connection/demo/handlers.ts src/api/connection/demo/connection.ts
git commit -m "feat(demo): nft ruleset from the demo firewall, a UPnP mapping and a foreign DNAT rule"
```

---

### Task 5: 接入安全体检的快照和评分

**Files:**
- Modify: `src/api/services/security-audit.ts`（`AuditSnapshot.exposure`、`getAuditSnapshot`）
- Modify: `src/features/security-audit/audit.ts`（`FindingId` 加 `kernel-only`、`unmanagedEntries`、评分）
- Modify: `src/i18n/locales/{en,zh-CN}/more.json`（`security.findingTitle` / `findingDetail` 加 `kernel-only`）
- Test: `src/features/security-audit/audit.test.ts`、`src/features/security-audit/fixes.test.ts`、`src/features/security-audit/screen.test.tsx`

**Interfaces:**
- Consumes: `getExposure(conn, { firewall, upnpd })`、`Exposure`、`ExposureEntry`（Task 3）。
- Produces:
  - `AuditSnapshot.exposure: Exposure | null`
  - `FindingId` 增加 `'kernel-only'`（level `warn`，params `{ n, list }`，无修复）
  - `export const unmanagedEntries: (e: Exposure) => ExposureEntry[]`（`audit.ts`：`kernel-only`、来源不是 UPnP、不是默认规则）

- [ ] **Step 1: 写失败的测试**

`src/features/security-audit/audit.test.ts`：

1. 导入区加 `import type { Exposure, ExposureEntry } from '@/api/services/exposure';`。
2. `snapshot` 构造函数里 `ntp: { section: 'ntp', enabled: true },` 之后加 `exposure: null,`。
3. 在 `describe('auditRouter', …)` 里 `it('skips what the router could not answer', …)` 之前加：

```ts
  it('warns about ways in that the live firewall has and the settings do not', () => {
    const entry = (e: Partial<ExposureEntry>): ExposureEntry => ({
      key: 'k',
      kind: 'forward',
      proto: 'tcp',
      extPort: '51413',
      target: '192.0.2.20',
      intPort: '51413',
      restricted: false,
      state: 'kernel-only',
      origin: 'other',
      builtin: false,
      ...e,
    });
    const exposure = (entries: ExposureEntry[], kernelChecked = true): Exposure => ({
      entries,
      kernelChecked,
      upnpEnabled: false,
    });
    const r = auditRouter(
      snapshot({
        exposure: exposure([
          entry({}),
          entry({ key: 'k2', proto: 'udp' }),
          // a UPnP mapping without a lease file entry, and a consistent forward: no warning
          entry({ key: 'u', kind: 'upnp', origin: 'upnp' }),
          entry({ key: 'c', state: 'consistent', origin: 'firewall' }),
        ]),
      }),
    );
    expect(r.findings).toEqual([{ id: 'kernel-only', level: 'warn', params: { n: '2', list: 'TCP 51413, UDP 51413' } }]);
    expect(r.score).toBe(90);
    // Nothing to compare against: no finding, and the check does not count.
    const unchecked = auditRouter(snapshot({ exposure: exposure([entry({ state: 'unchecked' })], false) }));
    expect(unchecked.findings).toEqual([]);
    expect(unchecked.checked).toBe(auditRouter(snapshot()).checked);
  });
```

4. `describe('getAuditSnapshot on the demo router', …)` 里把

```ts
    expect(auditRouter(snap).findings.map((f) => f.id)).toEqual(['upnp', 'port-forward']);
```

改为

```ts
    expect(snap.exposure).toMatchObject({ kernelChecked: true, upnpEnabled: true });
    expect(auditRouter(snap).findings.map((f) => f.id)).toEqual(['upnp', 'kernel-only', 'port-forward']);
```

`src/features/security-audit/fixes.test.ts`：

1. `snapshot` 构造函数里 `ntp: { section: 'ntp', enabled: true },` 之后加 `exposure: null,`。
2. `describe('fixing the demo router', …)` 末尾把

```ts
    expect(after.findings.map((f) => f.id)).toEqual(['port-forward']);
    expect(after.score).toBe(100);
```

改为

```ts
    // The BitTorrent client's own DNAT rule stays: the checkup only points it out.
    expect(after.findings.map((f) => f.id)).toEqual(['kernel-only', 'port-forward']);
    expect(after.score).toBe(90);
```

`src/features/security-audit/screen.test.tsx`：把 `expect(screen.getByText('90')).toBeTruthy();` 改为 `expect(screen.getByText('80')).toBeTruthy();`；把 `await waitFor(() => expect(screen.getByText('100')).toBeTruthy(), { timeout: 8_000 });` 改为 `await waitFor(() => expect(screen.getByText('90')).toBeTruthy(), { timeout: 8_000 });`；把 `expect(mockToast).toHaveBeenCalledWith('Fixed. Score 90 → 100');` 改为 `expect(mockToast).toHaveBeenCalledWith('Fixed. Score 80 → 90');`。

- [ ] **Step 2: 运行测试，确认失败**

Run: `npx jest src/features/security-audit`
Expected: FAIL（类型错误 `exposure` 不在 `AuditSnapshot` 上；演示的发现列表没有 `kernel-only`）。

- [ ] **Step 3: 实现快照**

`src/api/services/security-audit.ts`：

1. 导入区加 `import { getExposure, type Exposure } from './exposure';`。
2. `AuditSnapshot` 里 `ntp` 字段之后加：

```ts
  /** Ways in from the internet (settings, UPnP, live ruleset); null when the firewall could not be read. */
  exposure: Exposure | null;
```

3. 整个 `getAuditSnapshot` 换成：

```ts
/** Read-only: firewall, Wi-Fi, SSH and UPnP config, what is open to the internet, the release and the clock. */
export async function getAuditSnapshot(conn: RouterConnection): Promise<AuditSnapshot> {
  const [board, firewall, dropbear, upnpd] = await conn.batch([
    { object: 'system', method: 'board' },
    { object: 'uci', method: 'get', params: { config: 'firewall' } },
    { object: 'uci', method: 'get', params: { config: 'dropbear' } },
    { object: 'uci', method: 'get', params: { config: 'upnpd' } },
  ]);
  const fw = sections(firewall);
  const upnp = sections(upnpd);
  const parsedFirewall =
    fw && firewall.ok ? parseFirewall((firewall.data as { values: Record<string, UciSection> }).values) : null;
  const [radios, time, exposure] = await Promise.all([
    getRadios(conn).catch(() => []),
    getTimeSettings(conn).catch(() => null),
    parsedFirewall
      ? getExposure(conn, { firewall: parsedFirewall, upnpd: upnp }).catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    release: board.ok ? ((board.data as { release?: { version?: string } }).release?.version ?? '') : '',
    firewall: parsedFirewall,
    networks: radios.flatMap((r) => r.networks),
    dropbear: sections(dropbear),
    upnp: upnp ? upnp.some(upnpOn) : null,
    upnpSections: (upnp ?? []).filter(upnpOn).map((s) => s['.name']),
    clockOffsetSec: time ? time.offsetSec : null,
    ntp: time ? { section: time.ntpSection, enabled: time.ntp } : null,
    exposure,
  };
}
```

- [ ] **Step 4: 实现评分**

`src/features/security-audit/audit.ts`：

1. 导入区加 `import type { Exposure, ExposureEntry } from '@/api/services/exposure';`。
2. `FindingId` 联合类型里 `| 'clock'` 之后加 `| 'kernel-only'`。
3. `passwordSshServers` 之后加：

```ts
/**
 * Ways in the live firewall has and the settings don't: another program added them. UPnP mappings
 * without a lease file entry and OpenWrt's defaults are left out.
 */
export const unmanagedEntries = (e: Exposure): ExposureEntry[] =>
  e.entries.filter((x) => x.state === 'kernel-only' && x.origin !== 'upnp' && !x.builtin);
```

4. `auditRouter` 里 UPnP 那段

```ts
  if (s.upnp !== null) {
    checked += 1;
    if (s.upnp) findings.push({ id: 'upnp', level: 'warn', params: {} });
  }
```

之后加：

```ts
  if (s.exposure?.kernelChecked) {
    checked += 1;
    const unmanaged = unmanagedEntries(s.exposure);
    if (unmanaged.length) {
      findings.push({
        id: 'kernel-only',
        level: 'warn',
        params: {
          n: String(unmanaged.length),
          list: [...new Set(unmanaged.map((e) => `${e.proto.toUpperCase()} ${e.extPort}`))].join(', '),
        },
      });
    }
  }
```

- [ ] **Step 5: 字符串**

`src/i18n/locales/en/more.json`，`security.findingTitle` 里把

```json
      "clock": "The router’s clock is wrong"
```

改为

```json
      "clock": "The router’s clock is wrong",
      "kernel-only": "Ports opened outside the firewall settings ({{n}})"
```

`security.findingDetail` 里把

```json
      "clock": "It is about {{minutes}} min off from your phone. A wrong clock breaks HTTPS downloads, including plugin installs and package updates."
```

改为

```json
      "clock": "It is about {{minutes}} min off from your phone. A wrong clock breaks HTTPS downloads, including plugin installs and package updates.",
      "kernel-only": "{{list}}: the router's live firewall lets these in, but its settings don't list them, so another program added them. Check them under Open to the internet."
```

`src/i18n/locales/zh-CN/more.json`，`security.findingTitle` 里把

```json
      "clock": "路由器时间不准"
```

改为

```json
      "clock": "路由器时间不准",
      "kernel-only": "有 {{n}} 个端口在防火墙配置之外被打开"
```

`security.findingDetail` 里把

```json
      "clock": "和手机相差大约 {{minutes}} 分钟。时间不准会导致 HTTPS 下载（包括安装插件和更新软件包）失败。"
```

改为

```json
      "clock": "和手机相差大约 {{minutes}} 分钟。时间不准会导致 HTTPS 下载（包括安装插件和更新软件包）失败。",
      "kernel-only": "{{list}}：路由器正在生效的防火墙放行了这些端口，但配置里没有，是其他程序添加的。请在“对外开放”里核对。"
```

- [ ] **Step 6: 运行测试，确认通过**

Run: `npx jest src/features/security-audit src/i18n`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add src/api/services/security-audit.ts src/features/security-audit/audit.ts src/features/security-audit/audit.test.ts src/features/security-audit/fixes.test.ts src/features/security-audit/screen.test.tsx src/i18n/locales/en/more.json src/i18n/locales/zh-CN/more.json
git commit -m "feat(security): count ports opened outside the firewall settings in the checkup"
```

---

### Task 6: "对外开放"分区和撤销 UPnP 映射

**Files:**
- Create: `src/features/security-audit/exposure-view.ts`
- Create: `src/features/security-audit/exposure-view.test.ts`
- Create: `src/features/security-audit/ExposureSection.tsx`
- Create: `src/features/security-audit/exposure-screen.test.tsx`
- Modify: `src/hooks/security-audit.ts`（`useRevokeUpnp`）
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/more/security.tsx`（放入分区）
- Modify: `src/i18n/locales/{en,zh-CN}/more.json`（`security.exposure.*`）

**Interfaces:**
- Consumes: `Exposure`、`ExposureEntry`、`UpnpLease`、`revokeUpnp`（`@/api/services/exposure`）；`AuditSnapshot.exposure`（Task 5）；`useClients`、`useRouterMutation`（`@/hooks/router-queries`）；`RiskConfirm`、`ListRow`、`ListSection`、`Badge`、`GlassButton`、`useToast`、`describeError`。
- Produces:
  - `export type EntryTarget = { kind: 'router' } | { kind: 'zone'; zone: string } | { kind: 'host'; ip: string }`
  - `export function entryTarget(e: ExposureEntry): EntryTarget`
  - `export const entryTitle: (e: ExposureEntry, target: string) => string`
  - `export function visibleEntries(x: Exposure): { shown: ExposureEntry[]; builtin: number }`
  - `export function editHref(e: ExposureEntry): string | null`
  - `export function useRevokeUpnp()`（mutation，参数 `UpnpLease`，之后刷新 `['security-audit']`）
  - `export function ExposureSection({ exposure }: { exposure: Exposure })`

- [ ] **Step 1: 写展示逻辑的失败测试**

`src/features/security-audit/exposure-view.test.ts`：

```ts
import type { Exposure, ExposureEntry } from '@/api/services/exposure';

import { editHref, entryTarget, entryTitle, visibleEntries } from './exposure-view';

const entry = (e: Partial<ExposureEntry>): ExposureEntry => ({
  key: 'k',
  kind: 'forward',
  proto: 'tcp',
  extPort: '8443',
  target: '192.0.2.20',
  intPort: '443',
  restricted: false,
  state: 'consistent',
  origin: 'firewall',
  builtin: false,
  section: 'f1',
  ...e,
});

describe('exposure view', () => {
  it('tells the router, a zone and a host apart', () => {
    expect(entryTarget(entry({ target: 'router' }))).toEqual({ kind: 'router' });
    expect(entryTarget(entry({ target: 'zone:lan' }))).toEqual({ kind: 'zone', zone: 'lan' });
    expect(entryTarget(entry({}))).toEqual({ kind: 'host', ip: '192.0.2.20' });
  });

  it('writes the inside port only where it differs', () => {
    expect(entryTitle(entry({}), 'NAS')).toBe('TCP 8443 → NAS:443');
    expect(entryTitle(entry({ intPort: '8443' }), 'NAS')).toBe('TCP 8443 → NAS');
  });

  it('keeps OpenWrt’s default rules out of the list, as a count', () => {
    const x: Exposure = { entries: [entry({}), entry({ key: 'b', builtin: true })], kernelChecked: true, upnpEnabled: false };
    expect(visibleEntries(x)).toEqual({ shown: [x.entries[0]], builtin: 1 });
  });

  it('links port forwards and rules from the settings to their editors', () => {
    expect(editHref(entry({}))).toBe('/network/edit/forward?section=f1');
    expect(editHref(entry({ kind: 'rule', section: 'cfg 1' }))).toBe('/network/edit/rule?section=cfg%201');
    expect(editHref(entry({ kind: 'upnp', origin: 'upnp', section: undefined }))).toBeNull();
    expect(editHref(entry({ origin: 'other', state: 'kernel-only', section: undefined }))).toBeNull();
  });
});
```

- [ ] **Step 2: 运行测试，确认失败**

Run: `npx jest src/features/security-audit/exposure-view.test.ts`
Expected: FAIL，`Cannot find module './exposure-view'`。

- [ ] **Step 3: 实现展示逻辑**

`src/features/security-audit/exposure-view.ts`：

```ts
import type { Exposure, ExposureEntry } from '@/api/services/exposure';

/** How the "Open to the internet" list shows an entry. Pure. */

export type EntryTarget = { kind: 'router' } | { kind: 'zone'; zone: string } | { kind: 'host'; ip: string };

export function entryTarget(e: ExposureEntry): EntryTarget {
  if (e.target === 'router') return { kind: 'router' };
  if (e.target.startsWith('zone:')) return { kind: 'zone', zone: e.target.slice('zone:'.length) };
  return { kind: 'host', ip: e.target };
}

/** "TCP 8443 → NAS:443"; the inside port only where it differs from the outside one. */
export const entryTitle = (e: ExposureEntry, target: string) =>
  `${e.proto.toUpperCase()} ${e.extPort} → ${target}${e.intPort !== e.extPort ? `:${e.intPort}` : ''}`;

/** OpenWrt's default rules (DHCP renewal and the like) are only counted. */
export function visibleEntries(x: Exposure): { shown: ExposureEntry[]; builtin: number } {
  const shown = x.entries.filter((e) => !e.builtin);
  return { shown, builtin: x.entries.length - shown.length };
}

/** The editor of the port forward or traffic rule an entry comes from. */
export function editHref(e: ExposureEntry): string | null {
  if (e.origin !== 'firewall' || !e.section || e.state === 'kernel-only') return null;
  return `/network/edit/${e.kind === 'forward' ? 'forward' : 'rule'}?section=${encodeURIComponent(e.section)}`;
}
```

Run: `npx jest src/features/security-audit/exposure-view.test.ts`
Expected: PASS。

- [ ] **Step 4: 写体检页上的失败测试**

`src/features/security-audit/exposure-screen.test.tsx`：

```tsx
/**
 * The security checkup's "Open to the internet" section on the demo router: what it lists, the link to the
 * port forward editor, and revoking the UPnP mapping through the confirmation. Navigation chrome is stubbed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import SecurityCheckup from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/security';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
const mockToast = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/ui/Toast', () => ({ useToast: () => mockToast }));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, top }: { children: ReactNode; top?: ReactNode }) => createElement(View, null, top, children),
  };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockToast.mockClear();
});

it('lists the ways in and opens the port forward editor', async () => {
  await render(wrap(<SecurityCheckup />));
  await waitFor(() => expect(screen.getByText('Open to the internet')).toBeTruthy());
  // The BitTorrent client's DNAT rule is not in the settings.
  expect(screen.getByText('Not in settings')).toBeTruthy();
  expect(screen.getByText('Another program')).toBeTruthy();
  expect(screen.getByText(/OpenWrt default rule/)).toBeTruthy();
  await waitFor(() => expect(screen.getByText('TCP 8443 → NAS:443')).toBeTruthy());
  await fireEvent.press(screen.getByTestId(/^exposure-forward\|tcp\|8443\|/));
  expect(mockPush).toHaveBeenCalledWith('/network/edit/forward?section=cfg_fwd');
}, 20_000);

it('revokes the UPnP mapping after confirming', async () => {
  await render(wrap(<SecurityCheckup />));
  await waitFor(() => expect(screen.getByTestId(/^exposure-revoke-/)).toBeTruthy());
  await fireEvent.press(screen.getByTestId(/^exposure-revoke-/));
  expect(screen.getByText('Revoke UPnP mapping UDP 3074?')).toBeTruthy();
  expect(screen.getByText(/ask for it again/)).toBeTruthy();
  await fireEvent.press(screen.getAllByText('Revoke').at(-1)!);
  await waitFor(() => expect(screen.queryByTestId(/^exposure-revoke-/)).toBeNull(), { timeout: 8_000 });
  expect(mockToast).toHaveBeenCalledWith('UPnP mapping revoked');
}, 20_000);
```

Run: `npx jest src/features/security-audit/exposure-screen.test.tsx`
Expected: FAIL（找不到 "Open to the internet"）。

- [ ] **Step 5: hook**

`src/hooks/security-audit.ts`：导入区加 `import { revokeUpnp, type UpnpLease } from '@/api/services/exposure';`，文件末尾加：

```ts
/** Revokes one UPnP mapping; the checkup reads everything again afterwards. */
export function useRevokeUpnp() {
  return useRouterMutation((conn, lease: UpnpLease) => revokeUpnp(conn, lease), [['security-audit']]);
}
```

- [ ] **Step 6: 分区组件**

`src/features/security-audit/ExposureSection.tsx`：

```tsx
import { useRouter } from 'expo-router';
import { useState } from 'react';

import type { Exposure, ExposureEntry, UpnpLease } from '@/api/services/exposure';
import { useClients } from '@/hooks/router-queries';
import { useRevokeUpnp } from '@/hooks/security-audit';
import { useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { GlassButton } from '@/ui/GlassButton';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { Badge } from '@/ui/Status';
import { useToast } from '@/ui/Toast';

import { editHref, entryTarget, entryTitle, visibleEntries } from './exposure-view';

/**
 * The security checkup's "Open to the internet" section: every way in from the internet with where it
 * comes from and whether settings and live firewall agree. Port forwards and rules open their editor;
 * UPnP mappings can be revoked here.
 */
export function ExposureSection({ exposure }: { exposure: Exposure }) {
  const t = useT();
  const nav = useRouter();
  const toast = useToast();
  const clients = useClients();
  const revoke = useRevokeUpnp();
  const [pending, setPending] = useState<ExposureEntry | null>(null);

  const names = new Map((clients.data ?? []).flatMap((c) => (c.ipv4 ? [[c.ipv4, c.name] as const] : [])));
  const targetName = (e: ExposureEntry) => {
    const x = entryTarget(e);
    if (x.kind === 'router') return t('more:security.exposure.router');
    if (x.kind === 'zone') return t('more:security.exposure.zone', { zone: x.zone });
    return names.get(x.ip) ?? x.ip;
  };
  const { shown, builtin } = visibleEntries(exposure);
  const footer = [
    ...(exposure.kernelChecked ? [] : [t('more:security.exposure.noKernel')]),
    t('more:security.exposure.footer'),
    ...(builtin ? [t('more:security.exposure.builtinHidden', { n: builtin })] : []),
  ].join('\n');

  const run = async (lease: UpnpLease) => {
    try {
      await revoke.mutateAsync(lease);
      toast(t('more:security.exposure.revoked'));
    } catch (e) {
      toast(describeError(t, e).title, 'error');
    }
  };

  const row = (e: ExposureEntry) => {
    const href = editHref(e);
    const flagged = e.state === 'config-only' || e.state === 'kernel-only';
    return (
      <ListRow
        key={e.key}
        title={entryTitle(e, targetName(e))}
        subtitle={[t(`more:security.exposure.origin.${e.origin}`), e.name].filter(Boolean).join(' · ')}
        badges={
          flagged || e.restricted ? (
            <>
              {e.state === 'config-only' || e.state === 'kernel-only' ? (
                <Badge label={t(`more:security.exposure.state.${e.state}`)} tone="warning" />
              ) : null}
              {e.restricted ? <Badge label={t('more:security.exposure.restricted')} /> : null}
            </>
          ) : undefined
        }
        right={
          e.lease ? (
            <GlassButton
              compact
              label={t('more:security.exposure.revoke')}
              disabled={revoke.isPending}
              onPress={() => setPending(e)}
              testID={`exposure-revoke-${e.key}`}
            />
          ) : undefined
        }
        chevron={!!href}
        onPress={href ? () => nav.push(href) : undefined}
        testID={`exposure-${e.key}`}
      />
    );
  };

  return (
    <>
      <ListSection title={t('more:security.exposure.title')} footer={footer}>
        {shown.length ? shown.map(row) : <ListRow title={t('more:security.exposure.none')} disabled />}
      </ListSection>
      <RiskConfirm
        visible={!!pending}
        level="medium"
        disruptive
        title={
          pending
            ? t('more:security.exposure.revokeTitle', { port: `${pending.proto.toUpperCase()} ${pending.extPort}` })
            : ''
        }
        consequences={
          pending
            ? [
                t('more:security.exposure.revokeEffect', { device: targetName(pending) }),
                t('more:security.exposure.revokeAgain'),
              ]
            : []
        }
        confirmLabel={t('more:security.exposure.revoke')}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          const lease = pending?.lease;
          setPending(null);
          if (lease) void run(lease);
        }}
      />
    </>
  );
}
```

- [ ] **Step 7: 放进体检页**

`src/app/(tabs)/(overview,devices,wireless,network,more)/more/security.tsx`：

1. 导入区（`@/features/security-audit/fixes` 那组之后）加 `import { ExposureSection } from '@/features/security-audit/ExposureSection';`。
2. 把

```tsx
              />
            </ListSection>
          )}
        </>
      ) : audit.isError ? (
```

改为

```tsx
              />
            </ListSection>
          )}
          {data.snapshot.exposure ? <ExposureSection exposure={data.snapshot.exposure} /> : null}
        </>
      ) : audit.isError ? (
```

- [ ] **Step 8: 字符串**

`src/i18n/locales/en/more.json`，`security` 里把

```json
    "rolledBack": "The app couldn't reach the router afterwards, so the changes were undone."
  },
```

改为

```json
    "rolledBack": "The app couldn't reach the router afterwards, so the changes were undone.",
    "exposure": {
      "title": "Open to the internet",
      "none": "Nothing is open to the internet",
      "router": "this router",
      "zone": "zone {{zone}}",
      "origin": {
        "firewall": "Firewall",
        "upnp": "UPnP",
        "other": "Another program"
      },
      "state": {
        "config-only": "Not active",
        "kernel-only": "Not in settings"
      },
      "restricted": "Restricted",
      "footer": "Not active: in the settings, but the live firewall doesn't have it. Not in settings: another program added it. Restricted: only some senders or times get in. Tap a port forward or rule to edit it.",
      "noKernel": "The live firewall couldn't be read (no nft on this router), so only the settings are listed.",
      "builtinHidden": "{{n}} OpenWrt default rule(s) (DHCP renewal and the like) aren't listed.",
      "revoke": "Revoke",
      "revokeTitle": "Revoke UPnP mapping {{port}}?",
      "revokeEffect": "{{device}} loses this port. miniupnpd restarts and keeps the other mappings.",
      "revokeAgain": "The device may ask for it again later; to stop that, turn UPnP off.",
      "revoked": "UPnP mapping revoked"
    }
  },
```

`src/i18n/locales/zh-CN/more.json`，`security` 里把

```json
    "rolledBack": "改动后 app 连不回路由器，改动已自动撤销。"
  },
```

改为

```json
    "rolledBack": "改动后 app 连不回路由器，改动已自动撤销。",
    "exposure": {
      "title": "对外开放",
      "none": "没有对外开放的端口",
      "router": "路由器本机",
      "zone": "区域 {{zone}}",
      "origin": {
        "firewall": "防火墙",
        "upnp": "UPnP",
        "other": "其他程序"
      },
      "state": {
        "config-only": "未生效",
        "kernel-only": "配置里没有"
      },
      "restricted": "受限",
      "footer": "未生效：配置里有，但正在生效的防火墙里没有。配置里没有：由其他程序添加。受限：只对部分来源或时段开放。点端口转发或规则可以编辑。",
      "noKernel": "读不到正在生效的防火墙规则（路由器上没有 nft），这里只列出配置。",
      "builtinHidden": "另有 {{n}} 条 OpenWrt 默认规则（DHCP 续租等）未列出。",
      "revoke": "撤销",
      "revokeTitle": "撤销 UPnP 映射 {{port}}？",
      "revokeEffect": "{{device}} 会失去这个端口。miniupnpd 会重启，其余映射保留。",
      "revokeAgain": "设备之后可能重新申请；要彻底禁止，请关闭 UPnP。",
      "revoked": "已撤销 UPnP 映射"
    }
  },
```

- [ ] **Step 9: 运行测试，确认通过**

Run: `npx jest src/features/security-audit src/i18n`
Expected: PASS（含 `exposure-screen.test.tsx` 两个用例和改过分数的 `screen.test.tsx`）。

- [ ] **Step 10: 类型检查和 lint**

Run: `npm run typecheck && npx eslint src/features/security-audit src/hooks/security-audit.ts "src/app/(tabs)/(overview,devices,wireless,network,more)/more/security.tsx" --max-warnings 0`
Expected: 无错误、无警告。

- [ ] **Step 11: 提交**

```bash
git add src/features/security-audit/exposure-view.ts src/features/security-audit/exposure-view.test.ts src/features/security-audit/ExposureSection.tsx src/features/security-audit/exposure-screen.test.tsx src/hooks/security-audit.ts "src/app/(tabs)/(overview,devices,wireless,network,more)/more/security.tsx" src/i18n/locales/en/more.json src/i18n/locales/zh-CN/more.json
git commit -m "feat(security): Open to the internet section with UPnP revoke"
```

---

### Task 7: 真路由器上的核对和总闸

**Files:**
- Create: `test/integration/exposure.int.test.ts`

**Interfaces:**
- Consumes: `getExposure`（`src/api/services/exposure`）、`applyFirewallChanges`、`portForwardChanges`、`deleteSectionChanges`、`getFirewall`（`src/api/services/firewall`）、`connect`、`waitFor`（`test/integration/router.ts`）。
- Produces: 无新接口。

这个测试验证 nft 解析和真实 fw4 输出对得上（单元测试用的是手写夹具）。不要在本地对共享的 Docker 路由器跑；PR 合入 `main` 时 `integration.yml` 会在 QEMU OpenWrt 上跑它（路径过滤包含 `src/api/**` 和 `test/integration/**`）。如果确实要本地跑，先用 `RL_AGENT_NAME` / `RL_AGENT_NET` / `RL_AGENT_PORT` 起一台私有实例，再设 `ROUTER_URL` 指向它。

- [ ] **Step 1: 写集成测试**

`test/integration/exposure.int.test.ts`：

```ts
import { getExposure } from '../../src/api/services/exposure';
import {
  applyFirewallChanges,
  deleteSectionChanges,
  getFirewall,
  portForwardChanges,
} from '../../src/api/services/firewall';
import { connect, waitFor } from './router';

describe('exposure on a real router', () => {
  const { conn } = connect();

  it('finds every port the firewall settings open in the live fw4 ruleset', async () => {
    const e = await getExposure(conn);
    // Images without nft (fw3) only list the settings.
    if (!e.kernelChecked) return;
    expect(e.entries.filter((x) => x.origin === 'firewall' && x.state === 'config-only')).toEqual([]);
  });

  it('sees a new port forward in the kernel once the firewall has reloaded', async () => {
    const input = {
      name: 'RL-Exposure',
      protocols: ['tcp' as const],
      srcZone: 'wan',
      externalPort: '18443',
      destZone: 'lan',
      internalIp: '192.0.2.200',
      internalPort: '443',
    };
    await applyFirewallChanges(conn, portForwardChanges(input));
    try {
      const found = await waitFor(async () => {
        const e = await getExposure(conn);
        return !e.kernelChecked || e.entries.some((x) => x.name === 'RL-Exposure' && x.state === 'consistent');
      }, 30_000);
      expect(found).toBe(true);
    } finally {
      const added = (await getFirewall(conn)).forwards.find((f) => f.name === 'RL-Exposure');
      if (added) await applyFirewallChanges(conn, deleteSectionChanges(added.section));
    }
  }, 180_000);
});
```

- [ ] **Step 2: 类型检查**

Run: `npm run typecheck`
Expected: 无错误（集成测试也在 tsconfig 范围内）。

- [ ] **Step 3: 总闸**

Run: `scripts/verify.sh`
Expected: 末行 `verify: ok`。

- [ ] **Step 4: 手动看一眼（演示模式）**

用开发版 App 进入演示模式 → 更多 → 安全体检：分数 80；发现里有"Ports opened outside the firewall settings (1)"；"对外开放"列出 `TCP 51413`（Another program / Not in settings）、`TCP/UDP 8443 → NAS:443`、`UDP 3074 → Nintendo-Switch`（撤销按钮）、`UDP 51820 → this router`，页脚提到 1 条默认规则。撤销 UPnP 后该行消失；点 8443 那行进入端口转发编辑页。切到中文再看一遍文案。

- [ ] **Step 5: 提交并清理**

```bash
git add test/integration/exposure.int.test.ts
git commit -m "test(exposure): check the fw4 parser against a real router"
rm -rf /e/tmp/routelink-b-exposure
```

之后按 superpowers:finishing-a-development-branch 开 PR（本子项目单独一个 PR）。

---

## 自查

- **设计覆盖**：配置侧（启用、src wan/`*`、redirect + ACCEPT rule、tcpudp 展开、`a-b`、受限）→ Task 3；内核侧（fw4 WAN 链及跳转、非 fw4 表）→ Task 2（与设计的差异见 §0.3、§0.4）；UPnP 租约（`upnp_lease_file`、默认路径、`cgiRead`、行格式）→ Task 1；合并与三种状态 → Task 3（加 `unchecked`，§0.5）；读不到 nft → Task 3 测试 + Task 6 `noKernel`；撤销（`luci.upnp` 或删行 + 重启，`RiskConfirm`，撤销后重读）→ Task 1、Task 6；界面分区、设备名、来源、徽标、跳转转发编辑页 → Task 6（不做左滑，§0.9）；`kernel-only` 记警告 → Task 5；演示三条 → Task 4；夹具、契约测试、i18n、verify → Task 2/4/5/6/7。
- **类型一致**：`UpnpLease`、`ExposureEntry`、`Exposure`、`KernelItem`、`ConfigItem` 的字段在 Task 1–6 中一致；`getExposure(conn, { firewall, upnpd })` 在 Task 3 定义、Task 5 使用；`NFT` 在 Task 3 定义、Task 4 使用；`useRevokeUpnp` 在 Task 6 定义并使用；`unmanagedEntries` 在 Task 5 定义并使用。

## 执行记录（2026-12-30）

对照 openwrt/luci、openwrt/packages、miniupnp 上游源码复核后，实现与上文有以下不同，以代码为准：

| 项目 | 结论 |
|---|---|
| 读规则集的命令 | rpcd / cgi-io 按完整命令行匹配 ACL；默认只放行 `luci-mod-status-firewall` 里的 `/usr/sbin/nft --terse --json list ruleset`。§0.8 的 `-j -t` 在默认路由器上会被拒，改成 `--terse --json`（`--terse` 即 `-t`）。 |
| miniupnpd 的规则 | 它的 `jump upnp_prerouting` 在 fw4 的 `dstnat` 钩子链里（不在 `dstnat_wan`），规则形如 `iif "…" @nh,72,8 0x6 th dport N dnat ip to A:P`。遍历从 `dstnat` 钩子链只跟 `upnp*` 跳转，并把 `@nh,72,8` 读成 IPv4 协议号。夹具和演示改成这个形状。 |
| UPnP 映射的来源 | luci-app-upnp 的 ACL 只给 `luci.upnp get_status` / `delete_rule`，读不了租约文件，也不能执行 `sed`。改为先用 `get_status`（规则 + 租约匹配，`num` 作为 `delete_rule` 的 `token`），没有 `luci.upnp` 时才读租约文件。 |
| 撤销的保护 | `delete_rule` 删的是租约文件第 `num` 行，`num` 却是内核规则的序号。只有这条和同一次 `get_status` 里所有规则都有租约匹配、且内核里没有对不上租约的 UPnP 规则时才给"撤销"；撤销前重读再核对一次，不满足就拒绝（`upnp-revoke-unmatched`）。 |
| DMZ 和转到路由器本机 | 没有 `src_dport` 的转发按 `1-65535`，没有 `dest_ip` 的转发目标记为路由器本机；fw4 表里的 `redirect` 当作转到本机的 DNAT。其他程序的 `redirect`（透明代理、DNS 劫持）不算入口。 |
| 其他程序的 DNAT | 只匹配局域网接口（如 `iifname "br-lan"`）的不算入口；WAN 设备从 fw4 钩子链的分派规则里学到，支持 `eth*` 这类通配。 |
| 集成测试 | 改为要求 `kernelChecked` 为真（CI 的三个镜像都是 fw4 + LuCI）。没有在本地对共享路由器跑。 |
