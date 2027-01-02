# 借鉴 homelab-os（A）实施计划：仓库卫生测试 + 不编造数据

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 设计文档：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"设计"），本计划覆盖 §0 总体里 A 这一行、§A 和 §测试 中与 A 相关的部分。B–G 各有自己的计划。

**Goal:** 加一个扫描全部受版本控制文本文件的仓库卫生测试并清掉现有命中；把概览和资源页读数（CPU 负载、内存、WAN 速率、信号）在路由器没给出时从"0"改成"未知"，界面显示"—"或不显示。

**Architecture:** 卫生测试是一个 jest 测试 `src/repo-hygiene.test.ts`，用 `git ls-files` 列文件、逐行跑四条启发式规则，命中要么改成虚构值，要么进测试顶部带原因的白名单（白名单条目不再命中时测试也失败，防止白名单腐烂）。不编造数据只改解析层（`src/api/services/*` 的 `parse*` / `get*`）的类型和缺省值，再顺着 `tsc` 报错把消费方改成"未知时显示 — / 不显示 / 不画点"，每处都有测试固定。

**Tech Stack:** TypeScript、jest-expo、@testing-library/react-native、Node `child_process`（只在测试里用）、routelinkd 的 C 单测（只改测试里的地址字面量）。

## Global Constraints

- 只借思路和阈值，不搬 homelab-os 代码；实现照 RouteLink 现有分层（界面 → hooks → `src/api/services` → 协议 → `RouterConnection`）。
- 本计划不新增任何服务调用，所以演示连接（`src/api/connection/demo/`）不需要新实现；也不新增界面字符串，`src/i18n/locales/{en,zh-CN}` 只改一处示例地址（两种语言同时改）。
- 全局 `num(x) → 0` 的约定不在本次范围（设计 §A 原文）。
- 代码、代码注释、提交信息用英文；计划和设计用中文。提交信息末尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- 每个任务结束前跑 `scripts/verify.sh`（typecheck + `eslint --max-warnings 0` + jest）；整个 PR 一次过 `scripts/verify.sh`。
- 大文件和缓存放 E 盘：先 `export TMP=E:/tmp/routelink-a TEMP=E:/tmp/routelink-a`，jest 加 `--cacheDirectory E:/tmp/routelink-a/jest-cache`（`scripts/verify.sh` 会把参数原样交给 jest）；npm 缓存 `npm_config_cache=E:/tmp/routelink-a/npm-cache`。做完删掉 `E:/tmp/routelink-a`。
- 不碰 Docker 测试路由器（`scripts/dev-router.sh`、`scripts/agent-router.sh`）；`scripts/agent-test.sh` 只建临时容器跑 C 单测，可以用。
- **不默认推送**：提交留在本地分支，推送和开 PR 先问用户。
- 本计划文件和以后写的所有文档同样受卫生测试约束：举例时不要写出完整的少见私网地址、真实 MAC、个人路径或邮箱（写成 `192.168.2.*`、`3c:22:fb:61:…` 这样）。

---

## 0. 和设计不同或设计没写到的决定

1. **MAC 的"明显虚构"规则比设计多两条。** 设计列了 `00:00:…`、`00:11:22…`、`aa:bb…`（本地管理位已放行）和"字节几乎全相同"。仓库里大量测试和演示数据用"厂商前缀 + 计数器"（如演示路由器 `94:83:C4:00:00:10`、测试里 `00:1A:11:00:00:01`）和"等差序列"（`…:10:20:30`、`…:12:34:56`），只按设计的规则会有约 50 处误报。所以再加两条：第 4 字节为 `00`（前缀后接计数器）视为虚构；后 3 字节等差（步长非 0）视为虚构。真实设备第 4 字节恰好是 `00` 的概率 1/256，可以接受。按这套规则，现有文件里只剩一个像真实设备的 MAC（见 §1）。
2. **演示路由器的网段 `192.168.8.*` 进白名单，不改。** 它从演示数据第一版（`src/api/connection/demo/state.ts`）起就是演示路由器的 LAN，网站演示和约 30 个测试文件跟着用，合计约 100 行。改成别的网段收益很小、改动面很大。代价：真实 `192.168.8.*` 网络的数据泄漏这条测试抓不到——**请用户确认自己家里不是这个网段**；是的话改成把演示网段换掉（另开任务）。
3. **App 自己提议的访客网段 `192.168.3.*` 进白名单。** `freeGuestAddress`（`src/api/services/guest.ts`）从 `192.168.3.1` 开始找空闲网段，测试和演示里出现的是这个算法的输出，不是谁家的网络。
4. **维护者邮箱进白名单（只限两个 OpenWrt 包的 Makefile 和 LuCI 页面）。** OpenWrt 打包要求 `PKG_MAINTAINER`，LuCI 关于页也公开了这个地址，是用户有意公开的。**请用户确认保留。**
5. **设计里"`10.0.2.2` 允许"不需要实现**：私网规则只看 `192.168.x.y`，`10.0.2.2` 本来就不会命中。
6. **"不编造数据"的测试就近放在各 service 的测试和 `ResourcesCard.test.tsx` 里**（设计允许"或就近放在对应 service 的测试里"），不新建 `src/features/overview/readings.test.ts`。
7. **CPU 一项包括负载。** 资源卡片在读不到 `/proc/stat` 时用负载顶替 CPU（`ResourcesView` 的 `loadRow`），负载缺失时同样不能显示 `0.00`。CPU 占用本身（`cpuUsage` 返回 `null`，界面已显示"—"）和温度（`getTemperature` 返回 `null`，界面不显示）已经正确，只补测试固定。
8. **信号 0 dBm 视为"没有读数"。** iwinfo 在驱动不给信号时填 0（本仓库录制的 `test/fixtures/handmade/luci-rpc.getWirelessDevices.json` 里 AP 自己的 `"signal": 0` 就是这样），而 0 dBm 对客户端来说物理上不可能。`noise` 早就按 `!== 0` 处理，这里对齐。
9. **内存点用 `null` 表示未知**（`ResourcePoint.memory: number | null`），和同一结构里的 `cpu: number | null` 一致；快照和读数层（`SystemSnapshot`、`ResourceReading`）用可选字段（`undefined`）。
10. **范围外、但审查时发现的同类问题**（不在设计列出的五项读数里，本计划不改，列给后续）：
    - 系统运行时间 `parseSystem` 的 `uptimeSec: info.uptime ?? 0`、WAN 在线时长 `parseInterfaces` 的 `i.uptime ?? 0`（概览"系统""外网"卡片会显示"0 分钟"）。
    - 端口页 `src/api/services/ports.ts` 的 `rxBytes: s.rx_bytes ?? 0` 等计数。
    - 原生实时监控 `modules/routelink-native/.../LivePoller.kt` 的 `stats.optLong("rx_bytes")`（缺失时为 0）。
    - 漫游页 `parseMeshPeers` 的 `signal: Number(s.signal ?? 0)`、周边扫描 `src/api/services/wireless.ts` 和 `src/features/wifi-tools/channel.ts` 的 `?? -100`。

## 1. 现有命中（2026-12-30 在 `claude/homelab-os-review-6a7fd8` 上实测）

用 §2 Task 1 的规则对 `git ls-files` 实跑的结果（白名单之外 34 处，全部要处理）：

| 文件 | 类型 | 命中 | 处理 |
| --- | --- | --- | --- |
| `src/ai/redact.test.ts:18,34,35,36` | MAC | `3c:22:fb:61:…`（大小写各一，共 5 处），后三字节看起来像真实设备 | 改成虚构值：`61:0e:8d` → `00:0e:8d`（打码测试只看前三字节，结论不变） |
| `src/features/terminal/demoShell.ts:60` | MAC | 同上，演示终端里的 hostapd 日志 | 同上 |
| `docs/superpowers/plans/2026-10-05-routelink-m1.md:393` | 个人路径 | `/c/Users/<用户名>/.gradle` | 改成 `"$USERPROFILE/.gradle"` |
| `src/api/services/routes.test.ts`（17、18、25、58、135、170、229、238、279、293 行，共 12 处） | 私网 | `192.168.2.*`（第二个 LAN 网段） | 改成 `192.168.10.*` |
| `src/utils/net.test.ts:168` | 私网 | `192.168.2.*`（"不在 /24 里"的例子） | 改成 `192.168.10.*` |
| `openwrt/routelinkd/src/tests/test_addr.c:56` | 私网 | `192.168.2.*`（同上） | 改成 `192.168.10.*` |
| `docs/superpowers/plans/2026-10-05-routelink-p1.md:399` | 私网 | `192.168.2.*`（上面 C 测试在计划里的那一行） | 改成 `192.168.10.*` |
| `openwrt/routelinkd/src/tests/test_classify.c`（10、14、66、69 行，共 5 处） | 私网 | `192.168.2.*`，注释写明是访客网段 | 改成访客网段 `192.168.3.*`（白名单 3） |
| `src/features/wifi-tools/intruders.test.ts:47` | 私网 | `192.168.2.*`，"Guest phone" | 改成 `192.168.3.*` |
| `src/features/background/check.test.ts:47,97,120` | 私网 | `http://192.168.{9,20,30}.1`（三台虚构路由器） | 改成 `http://10.0.{9,20,30}.1` |
| `src/app/add-router/index.tsx:135`、`src/i18n/locales/en/routers.json:29`、`src/i18n/locales/zh-CN/routers.json:29` | 私网 | 扫描范围的示例 `192.168.5.*/24` | 改成 `192.168.10.0/24`（中英文同时改） |

进白名单的（每条在测试里写原因）：

| 类型 | 值 | 限定文件 | 原因 |
| --- | --- | --- | --- |
| 私网 | `192.168.8.*` | — | 演示路由器的 LAN（§0.2） |
| 私网 | `192.168.3.*` | — | App 提议的访客网段（§0.3） |
| 私网 | `192.168.4.*` 中的 `.20` 这一个 | `src/api/services/guest.test.ts` | 一个覆盖 x = 4..7 的 /22，测试 `freeGuestAddress` 要跳到 8 |
| 路径 | `/home/pptruser` | `scripts/luci-screenshots.sh` | puppeteer Docker 镜像里的用户 |
| 邮箱 | `noreply@anthropic.com` | — | 计划和设计里引用的提交署名 |
| 邮箱 | 维护者邮箱 | `openwrt/routelinkd/Makefile`、`openwrt/luci-app-routelink/` | 公开的包维护者地址（§0.4） |
| 邮箱 | `…@openssh.com`、`…@libssh.org` | `scripts/ci/selftest-ssh.py` | SSH 算法名，不是邮箱 |
| 邮箱 | 任意 | `test/fixtures/openwrt-*/file.exec.*` | 从官方 OpenWrt 镜像录制：内核横幅和软件包元数据里的上游作者 |

不算命中的（规则本身放行）：`root@127.0.0.1` 这类 ssh 目标（域名是 IP）、`example.com` 等保留域名、全部 `XX:…:00:xx:xx` 计数器式 MAC、`02:`/`DA:` 等本地管理 MAC、`00:00:00:00:00:00`。

## 2. 文件结构

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `src/repo-hygiene.test.ts` | 新建 | 卫生规则、白名单、扫描 `git ls-files` |
| §1 表里的 13 个文件 | 修改 | 换成虚构值 |
| `src/api/services/system.ts` | 修改 | `load`、`memory` 缺失为 `undefined`；新增 `memoryShare` |
| `src/api/services/resources.ts` | 修改 | 读数和历史点的内存、负载可缺失 |
| `src/features/overview/ResourcesCard.tsx` | 修改 | 缺失显示"—"，不画点 |
| `src/ai/tools.ts`、`src/widgets/read.ts`、`src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx` | 修改 | 改用 `memoryShare` |
| `src/api/services/network.ts` | 修改 | `DeviceCounters.rx/tx` 可缺失 |
| `src/hooks/router-queries.ts`、`src/widgets/read.ts`、`src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx` | 修改 | 计数缺失时不算速率、不显示 |
| `src/api/services/clients.ts`、`src/api/services/agent-wifi.ts`、`src/api/group/stations.ts`、`src/features/wifi-tools/useGroupWifi.ts` | 修改 | 信号可缺失 |
| `src/features/wifi-tools/monitor.ts`、`src/features/devices/DeviceRow.tsx`、`src/features/devices/DeviceDetail.tsx`、`src/app/(tabs)/(overview,devices,wireless,network,more)/devices/intruders.tsx` | 修改 | 信号缺失时不画信号格、不显示"undefined dBm" |
| 各自的 `*.test.ts(x)`，新建 `src/api/services/agent-wifi.test.ts` | 修改 / 新建 | 固定上述行为 |

---

## 3. 任务

### Task 0: 准备

- [ ] **Step 1: 装依赖**（worktree 里没有 `node_modules`）

```bash
export TMP=E:/tmp/routelink-a TEMP=E:/tmp/routelink-a
mkdir -p "$TMP"
npm_config_cache=E:/tmp/routelink-a/npm-cache npm ci
```

Expected: 结束时没有 `ERR!`；`postinstall` 的 patch-package 打完补丁。

- [ ] **Step 2: 基线**

Run: `npm run -s typecheck && npx jest --silent --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/system.test.ts`
Expected: typecheck 无输出，jest `Tests: … passed`。

---

### Task 1: 仓库卫生测试，并清掉现有命中

**Files:**
- Create: `src/repo-hygiene.test.ts`
- Modify: `src/ai/redact.test.ts:18,34-36`、`src/features/terminal/demoShell.ts:60`、`docs/superpowers/plans/2026-10-05-routelink-m1.md:393`、`docs/superpowers/plans/2026-10-05-routelink-p1.md:399`、`src/api/services/routes.test.ts`、`src/utils/net.test.ts:168`、`openwrt/routelinkd/src/tests/test_addr.c:56`、`openwrt/routelinkd/src/tests/test_classify.c:10,14,66,69`、`src/features/wifi-tools/intruders.test.ts:47`、`src/features/background/check.test.ts:47,97,120`、`src/app/add-router/index.tsx:135`、`src/i18n/locales/en/routers.json:29`、`src/i18n/locales/zh-CN/routers.json:29`

**Interfaces:**
- Consumes: 无。
- Produces: 测试文件内部的 `hitsIn(line): Hit[]`、`ALLOWED: Allowed[]`（不导出）。以后要加白名单只改 `ALLOWED`，每条必须写 `reason`。

- [ ] **Step 1: 写测试**

新建 `src/repo-hygiene.test.ts`，内容完整如下（已按仓库的 prettier 配置排版）：

```ts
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
```

说明（给执行者）：
- 样例用 `mac(...)`、`ip(...)` 和字符串拼接在运行时组装，文件自己的源码不会命中自己的规则；白名单里的正则因为有 `\.`、`\/` 转义也不会命中。以后改这个文件时保持这个写法，不要把完整的样例地址直接写进源码。
- 新文件必须先 `git add` 才会被 `git ls-files` 扫到。

- [ ] **Step 2: 跑测试，确认失败且命中正是 §1 的 34 处**

```bash
git add src/repo-hygiene.test.ts
npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/repo-hygiene.test.ts
```

Expected: `Tests: 1 failed, 5 passed, 6 total`；失败的是 `hold no real MACs…`，`Received` 数组 34 行，文件和行号与 §1 第一张表一致（`unused` 那条通过）。如果多出别的行（比如这期间别的分支合进来了新文件），按 §1 的原则处理：能改成虚构值就改，确实要保留才进 `ALLOWED` 并写原因。

- [ ] **Step 3: 换成虚构值**

```bash
sed -i 's/61:0e:8d/00:0e:8d/g; s/61:0E:8D/00:0E:8D/g' src/ai/redact.test.ts src/features/terminal/demoShell.ts
sed -i 's#/c/Users/[A-Za-z0-9._-]*/\.gradle#"$USERPROFILE/.gradle"#' docs/superpowers/plans/2026-10-05-routelink-m1.md
sed -i 's/192\.168\.2\./192.168.10./g' src/api/services/routes.test.ts src/utils/net.test.ts openwrt/routelinkd/src/tests/test_addr.c docs/superpowers/plans/2026-10-05-routelink-p1.md
sed -i 's/192\.168\.2\./192.168.3./g' openwrt/routelinkd/src/tests/test_classify.c src/features/wifi-tools/intruders.test.ts
sed -i 's#http://192\.168\.\(9\|20\|30\)\.1#http://10.0.\1.1#' src/features/background/check.test.ts
sed -i 's#192\.168\.5\.0/24#192.168.10.0/24#' src/app/add-router/index.tsx src/i18n/locales/en/routers.json src/i18n/locales/zh-CN/routers.json
git diff --stat
```

Expected（`git diff --stat`，不含新测试文件）：

```
 docs/superpowers/plans/2026-10-05-routelink-m1.md |  2 +-
 docs/superpowers/plans/2026-10-05-routelink-p1.md |  2 +-
 openwrt/routelinkd/src/tests/test_addr.c          |  2 +-
 openwrt/routelinkd/src/tests/test_classify.c      |  8 ++++----
 src/ai/redact.test.ts                             |  8 ++++----
 src/api/services/routes.test.ts                   | 20 ++++++++++----------
 src/app/add-router/index.tsx                      |  2 +-
 src/features/background/check.test.ts             |  6 +++---
 src/features/terminal/demoShell.ts                |  2 +-
 src/features/wifi-tools/intruders.test.ts         |  2 +-
 src/i18n/locales/en/routers.json                  |  2 +-
 src/i18n/locales/zh-CN/routers.json               |  2 +-
 src/utils/net.test.ts                             |  2 +-
 13 files changed, 30 insertions(+), 30 deletions(-)
```

再看一眼两处容易写错的：`sed -n 393p docs/superpowers/plans/2026-10-05-routelink-m1.md` 应为 ``- `du -sh "$USERPROFILE/.gradle"` 应该没有增长，新缓存都写在 `D:/.gradle-home`。``；`git diff openwrt/routelinkd/src/tests/test_classify.c` 里访客网段、路由器地址和两台设备地址都变成了 `192.168.3.*`，注释 `/* guest */` 不变。

- [ ] **Step 4: 跑测试，确认通过**

```bash
npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/repo-hygiene.test.ts src/ai/redact.test.ts src/api/services/routes.test.ts src/utils/net.test.ts src/features/background/check.test.ts src/features/wifi-tools/intruders.test.ts src/features/terminal src/i18n
```

Expected: 全部 PASS（实测 12 个文件、164 个测试）。

- [ ] **Step 5: C 单测**（改了两个 C 测试的地址）

Run: `scripts/agent-test.sh 'test_addr|test_classify'`
Expected: `100% tests passed`。

- [ ] **Step 6: 门禁并提交**

```bash
scripts/verify.sh --cacheDirectory E:/tmp/routelink-a/jest-cache
git add -A src/repo-hygiene.test.ts src/ai/redact.test.ts src/features/terminal/demoShell.ts docs/superpowers/plans/2026-10-05-routelink-m1.md docs/superpowers/plans/2026-10-05-routelink-p1.md src/api/services/routes.test.ts src/utils/net.test.ts openwrt/routelinkd/src/tests/test_addr.c openwrt/routelinkd/src/tests/test_classify.c src/features/wifi-tools/intruders.test.ts src/features/background/check.test.ts src/app/add-router/index.tsx src/i18n/locales/en/routers.json src/i18n/locales/zh-CN/routers.json
git commit -m "test: repo hygiene check for real MACs, home subnets, personal paths and e-mail

Scans every tracked text file; made-up values pass, the few that must stay
are allowlisted with a reason. Replaces the existing hits with fictional
values.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Expected: `verify: ok`。

---

### Task 2: 负载和内存缺失时不补 0

**Files:**
- Modify: `src/api/services/system.ts:19-23,52-80,99-101`
- Modify: `src/api/services/resources.ts:46-52,66-73,79-89,126-133`
- Modify: `src/features/overview/ResourcesCard.tsx:46-49,54,77-100`
- Modify: `src/ai/tools.ts:9,109-116`、`src/widgets/read.ts:5,72`、`src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx:7,84`
- Test: `src/api/services/system.test.ts`、`src/api/services/resources.test.ts`、`src/features/overview/ResourcesCard.test.tsx`
- Modify（类型跟着变的现有断言）：`src/api/services/versions.test.ts:26`、`test/integration/system.int.test.ts:12`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `SystemSnapshot.load?: [number, number, number]`、`SystemSnapshot.memory?: { total; available; used; buffered; cached }`（之前都是必填）。
  - `export const memoryShare = (s: SystemSnapshot): number | undefined`（`src/api/services/system.ts`）：已用内存占比 0..1，没有内存数据时 `undefined`。
  - `loadRatio(s)` 在没有负载时返回 `null`（签名不变）。
  - `ResourceReading.load?`、`ResourceReading.memory?: { used; total }`；`ResourcePoint.memory: number | null`、`memUsed?: number`、`memTotal?: number`、`load?: [number, number, number]`。

- [ ] **Step 1: 写失败的测试**

`src/api/services/system.test.ts`：第 3 行的 import 改成

```ts
import { getSystem, getTemperature, loadRatio, memoryShare, parseSystem, reboot } from './system';
```

在 `describe('getTemperature', () => {` 之前插入：

```ts
describe('parseSystem without readings', () => {
  it('leaves load and memory unset instead of reporting 0', () => {
    const s = parseSystem({}, {});
    expect(s.load).toBeUndefined();
    expect(s.memory).toBeUndefined();
    expect(loadRatio({ ...s, cpuCores: 4 })).toBeNull();
    expect(memoryShare(s)).toBeUndefined();
  });

  it('needs a total and an available (or free) figure for memory', () => {
    expect(parseSystem({}, { memory: { total: 1000 } }).memory).toBeUndefined();
    expect(parseSystem({}, { memory: { available: 400 } }).memory).toBeUndefined();
    expect(parseSystem({}, { memory: { total: 1000, free: 400 } }).memory).toMatchObject({ used: 600 });
    expect(memoryShare(parseSystem({}, { memory: { total: 1000, available: 250 } }))).toBe(0.75);
  });

  it('ignores a short or broken load array', () => {
    expect(parseSystem({}, { load: [65536] }).load).toBeUndefined();
    expect(parseSystem({}, { load: [65536, NaN, 0] }).load).toBeUndefined();
  });
});
```

在 `describe('getTemperature')` 里 `reads the hottest sensor…` 之后加：

```ts
  it('is null, not 0, when the answer holds no reading', async () => {
    const conn = new FixtureConnection().override('luci.getTempInfo', ok({}));
    await expect(getTemperature(conn)).resolves.toBeNull();
  });
```

`src/api/services/resources.test.ts`：第 1 行改成

```ts
import { FixtureConnection, ok } from '../../../test/fixture-connection';
```

在 `it('keeps the newest \`capacity\` points', () => {` 之前插入：

```ts
  it('keeps memory and load unknown when the router leaves them out', () => {
    const tr = new ResourceTracker();
    const p = tr.push(1_000, { stat: null, statDenied: true })!;
    expect(p).toMatchObject({ cpu: null, memory: null });
    expect(p.memUsed).toBeUndefined();
    expect(p.load).toBeUndefined();
  });
```

在 `it('does not ask for /proc/stat once it is known to be denied', async () => {` 之前插入：

```ts
  it('passes on missing memory and load', async () => {
    const r = await readResources(new FixtureConnection().override('system.info', ok({ uptime: 5 })), false);
    expect(r.memory).toBeUndefined();
    expect(r.load).toBeUndefined();
  });
```

`src/features/overview/ResourcesCard.test.tsx`：在 `it('shows a skeleton without system data', async () => {` 之前插入：

```tsx
it('shows a dash, not 0, for memory and load the router did not report', async () => {
  const bare = parseSystem({}, {});
  const blind: ResourcePoint = { t: 0, cpu: 0.2, cores: [], memory: null };
  await render(<ResourcesView system={bare} history={{ series: [blind], latest: blind, cpuAvailable: false }} />);
  expect(screen.getByLabelText('Memory —')).toBeTruthy();
  expect(screen.getByLabelText('Load —')).toBeTruthy();
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/system.test.ts src/api/services/resources.test.ts src/features/overview/ResourcesCard.test.tsx`
Expected: FAIL。`parseSystem without readings` 里 `expect(s.load).toBeUndefined()` 收到 `[0, 0, 0]`、`memoryShare is not a function`；`keeps memory and load unknown…` 抛 `Cannot read properties of undefined (reading 'total')`；卡片测试找不到 `Memory —`（实际标签是 `Memory 0%, …`）。`getTemperature` 的新测试本来就通过（固定现状）。

- [ ] **Step 3: 改 `src/api/services/system.ts`**

接口里两个字段（第 19–23 行）改成：

```ts
  /** Already divided by 65536; unset when `system info` has no load. */
  load?: [number, number, number];
  cpuCores: number | null;
  /** Bytes; unset when `system info` has no total or no available/free memory. */
  memory?: { total: number; available: number; used: number; buffered: number; cached: number };
```

在 `function storage(…)` 之后、`export function parseSystem` 之前加：

```ts
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The 1/5/15-minute load, or undefined when the router left it out (never a made-up 0). */
function loadOf(load?: number[]): [number, number, number] | undefined {
  const three = Array.isArray(load) ? load.slice(0, 3) : [];
  return three.length === 3 && three.every(finite)
    ? (three.map((l) => l / 65536) as [number, number, number])
    : undefined;
}

/** Memory in bytes, or undefined without a total and an available (or free) figure. */
function memoryOf(mem: Info['memory']): SystemSnapshot['memory'] {
  const total = mem?.total;
  const available = mem?.available ?? mem?.free;
  if (!finite(total) || total <= 0 || !finite(available)) return undefined;
  return {
    total,
    available,
    used: Math.max(0, total - available),
    buffered: mem?.buffered ?? 0,
    cached: mem?.cached ?? 0,
  };
}
```

`parseSystem` 里删掉这四行：

```ts
  const mem = info.memory ?? {};
  const total = mem.total ?? 0;
  const available = mem.available ?? mem.free ?? 0;
  const load = (info.load ?? [0, 0, 0]).slice(0, 3).map((l) => l / 65536) as [number, number, number];
```

返回对象里 `load,` 改成 `load: loadOf(info.load),`，整个 `memory: { total, available, used: …, buffered: …, cached: … },` 块改成 `memory: memoryOf(info.memory),`。

`loadRatio` 和它的注释改成，并在后面加 `memoryShare`：

```ts
/** 1-minute load relative to the core count, 0..1 (null when the core count or the load is unknown). */
export const loadRatio = (s: SystemSnapshot): number | null =>
  s.cpuCores && s.load ? Math.min(1, s.load[0] / s.cpuCores) : null;

/** Used memory share 0..1; undefined when the router did not report memory. */
export const memoryShare = (s: SystemSnapshot): number | undefined =>
  s.memory ? Math.min(1, s.memory.used / s.memory.total) : undefined;
```

- [ ] **Step 4: 改 `src/api/services/resources.ts`**

```ts
export interface ResourceReading {
  /** Already divided by 65536; unset when the router did not report it. */
  load?: [number, number, number];
  /** Bytes; unset when the router did not report it. */
  memory?: { used: number; total: number };
```

`readResources` 的返回里 `memory: { used: s.memory.used, total: s.memory.total },` 改成：

```ts
    memory: s.memory && { used: s.memory.used, total: s.memory.total },
```

`ResourcePoint` 的后四个字段改成：

```ts
  /** Memory used share 0..1; null when the router did not report memory. */
  memory: number | null;
  memUsed?: number;
  memTotal?: number;
  load?: [number, number, number];
}
```

`ResourceTracker.push` 里构造 `point` 的三行改成：

```ts
      memory: r.memory ? Math.min(1, r.memory.used / r.memory.total) : null,
      memUsed: r.memory?.used,
      memTotal: r.memory?.total,
```

- [ ] **Step 5: 改资源卡片 `src/features/overview/ResourcesCard.tsx`**

```ts
  const memUsed = latest?.memUsed ?? system.memory?.used;
  const memTotal = latest?.memTotal ?? system.memory?.total;
  const load = latest?.load ?? system.load;
```

```ts
  const loadValues = series.flatMap((p) => (p.load ? [p.load[0]] : []));
```

内存行的 `value`、`detail`、`values` 改成：

```tsx
      // Not reported by the router: a dash, never a made-up 0 %.
      value={memUsed !== undefined && memTotal ? formatPercent(memUsed / memTotal) : '—'}
      detail={memUsed !== undefined && memTotal ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : undefined}
      color={colors.chartUp}
      values={series.flatMap((p: ResourcePoint) => (p.memory === null ? [] : [p.memory * 100]))}
```

负载行的 `value`、`detail` 改成：

```tsx
      value={load ? load[0].toFixed(2) : '—'}
      detail={
        load
          ? t('overview:resources.loadDetail', {
              l1: load[0].toFixed(2),
              l5: load[1].toFixed(2),
              l15: load[2].toFixed(2),
            })
          : undefined
      }
```

- [ ] **Step 6: 其他消费方改用 `memoryShare`**

`src/ai/tools.ts`：第 9 行 import 改成 `import { getSystem, memoryShare, reboot } from '@/api/services/system';`；`const m = system.memory;` 改成 `const memory = memoryShare(system);`；`memory_used_percent:` 那一行改成：

```ts
        memory_used_percent: memory === undefined ? undefined : Math.round(memory * 100),
```

（`load_1_5_15: system.load` 不用改：没有负载时这个字段为 `undefined`，交给 AI 的 JSON 里就没有它。）

`src/widgets/read.ts`：第 5 行 import 改成 `import { getSystem, getTemperature, loadRatio, memoryShare } from '@/api/services/system';`；`memory: system.memory.total ? … : undefined,` 改成 `memory: memoryShare(system),`。

`src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx`：第 7 行 import 改成 `import { loadRatio, memoryShare } from '@/api/services/system';`；`memory: s.memory.total ? s.memory.used / s.memory.total : undefined,` 改成 `memory: memoryShare(s),`。

- [ ] **Step 7: 现有断言跟着类型改**

```bash
sed -i 's/expect(s\.load\[1\])/expect(s.load?.[1])/; s/expect(s\.memory\.total)/expect(s.memory?.total)/; s/expect(s\.memory\.used)/expect(s.memory?.used)/' src/api/services/system.test.ts
sed -i 's/expect(s\.memory\.total)/expect(s.memory?.total)/' src/api/services/versions.test.ts test/integration/system.int.test.ts
sed -i 's/expect(r\.memory\.total)/expect(r.memory?.total)/; s/expect(r\.load\[1\])/expect(r.load?.[1])/; s/memory\.push(p\.memUsed))/memory.push(p.memUsed!))/' src/api/services/resources.test.ts
npm run -s typecheck
```

Expected: typecheck 无输出。如果还有报错，只可能是这一步漏掉的断言：同样加 `?.` 或 `!`，不要改业务代码去迁就。

- [ ] **Step 8: 跑测试，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/system.test.ts src/api/services/resources.test.ts src/api/services/versions.test.ts src/features/overview src/widgets src/ai src/api/connection/demo`
Expected: 全部 PASS（实测 21 个文件、197 个测试；演示模式的资源历史 `demoResourceHistory` 照样给出完整数值，不受影响）。

- [ ] **Step 9: 门禁并提交**

```bash
scripts/verify.sh --cacheDirectory E:/tmp/routelink-a/jest-cache
git add src/api/services/system.ts src/api/services/resources.ts src/features/overview/ResourcesCard.tsx src/ai/tools.ts src/widgets/read.ts "src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx" src/api/services/system.test.ts src/api/services/resources.test.ts src/features/overview/ResourcesCard.test.tsx src/api/services/versions.test.ts test/integration/system.int.test.ts
git commit -m "fix(app): show load and memory as unknown, not 0, when the router leaves them out

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: WAN 字节计数缺失时不算出 0 bit/s

**Files:**
- Modify: `src/api/services/network.ts:75-100`
- Modify: `src/hooks/router-queries.ts:179-180`、`src/widgets/read.ts:57-64`、`src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx:117-118`
- Test: `src/api/services/network.test.ts`、`src/widgets/widgets.test.ts`
- Modify（类型跟着变）：`src/api/connection/demo/contract.test.ts:138`

**Interfaces:**
- Consumes: 无（与 Task 2 独立；两者都改了 `src/widgets/read.ts`，但改的是不同的行）。
- Produces: `DeviceCounters.rx?: number`、`DeviceCounters.tx?: number`（之前必填，缺失时是 0）。

- [ ] **Step 1: 写失败的测试**

`src/api/services/network.test.ts`：在 `it('reconnects an interface with ifdown + ifup and rejects odd names', …)` 之前插入：

```ts
it('leaves byte counters unset for a device without statistics', async () => {
  const conn = new FixtureConnection().override('luci-rpc.getNetworkDevices', ok({ 'pppoe-wan': { up: true } }));
  const counters = await getDeviceCounters(conn);
  expect(counters['pppoe-wan']).toMatchObject({ up: true });
  expect(counters['pppoe-wan'].rx).toBeUndefined();
  expect(counters['pppoe-wan'].tx).toBeUndefined();
});
```

`src/widgets/widgets.test.ts`：在 `describe('reading the router for the widgets')` 里、`it('calls a router that does not answer offline, …')` 之前插入：

```ts
  it('gives no WAN rate when the router has no byte counters for the WAN device', async () => {
    let clock = 1_800_000_000_000;
    const conn = new DemoConnection(2026, () => clock, 0);
    const call = conn.call.bind(conn);
    jest.spyOn(conn, 'call').mockImplementation(async (object, method, params, options) => {
      const r = await call<Record<string, object>>(object, method, params, options);
      if (object !== 'luci-rpc' || method !== 'getNetworkDevices') return r as never;
      return Object.fromEntries(Object.entries(r).map(([name, d]) => [name, { ...d, stats: {} }])) as never;
    });
    const sleep = jest.fn(async (ms: number) => {
      clock += ms;
    });
    const data = await readWidgetData(conn, 'Demo', sleep, () => clock);
    expect(data.online).toBe(true);
    expect(data.rxBps).toBeUndefined();
    expect(data.txBps).toBeUndefined();
    expect(sleep).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/network.test.ts src/widgets/widgets.test.ts`
Expected: FAIL。`rx` 收到 `0`；小组件测试 `rxBps` 收到 `0`，`sleep` 被调用了一次。

- [ ] **Step 3: 改 `src/api/services/network.ts`**

```ts
export interface DeviceCounters {
  /** Bytes since the device came up; unset when the router reports no statistics for it. */
  rx?: number;
  tx?: number;
  up: boolean;
  mac?: string;
  speedMbps?: number;
  duplex?: 'full' | 'half';
}

const bytes = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
```

`getDeviceCounters` 循环里两行改成：

```ts
      rx: bytes(d.stats?.rx_bytes),
      tx: bytes(d.stats?.tx_bytes),
```

- [ ] **Step 4: 改消费方**

`src/hooks/router-queries.ts`（`useTraffic` 里）：

```ts
      const counters = (await getDeviceCounters(conn))[wanDevice ?? ''];
      // No byte counters for the WAN device: no point, rather than a made-up 0 bit/s.
      if (counters?.rx !== undefined && counters.tx !== undefined) tracker.push(Date.now(), counters.rx, counters.tx);
```

（概览"实时流量"卡片在没有点时已经显示"—"和"正在收集…"，不用改。）

`src/widgets/read.ts`（`readWidgetData` 里）：

```ts
  const before = wan?.device ? counters?.[wan.device] : undefined;
  // No byte counters for the WAN device: no rate, rather than a made-up 0 bit/s.
  if (wan?.device && before?.rx !== undefined && before.tx !== undefined) {
    await sleep(SAMPLE_MS);
    const after = (await optional(getDeviceCounters(conn)))?.[wan.device];
    const dt = (now() - first) / 1000;
    if (after?.rx !== undefined && after.tx !== undefined && dt > 0 && after.rx >= before.rx && after.tx >= before.tx) {
      rates = { rxBps: ((after.rx - before.rx) * 8) / dt, txBps: ((after.tx - before.tx) * 8) / dt };
    }
  }
```

`src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx`（`InfoGrid` 跳过没有值的项）：

```tsx
                { label: t('network:detail.received'), value: c.rx === undefined ? undefined : formatBytes(c.rx) },
                { label: t('network:detail.sent'), value: c.tx === undefined ? undefined : formatBytes(c.tx) },
```

`src/api/connection/demo/contract.test.ts:138`：

```ts
    expect(after.rx).toBeGreaterThan(before.rx!);
```

- [ ] **Step 5: 类型检查并跑测试**

```bash
npm run -s typecheck
npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/network.test.ts src/widgets/widgets.test.ts src/api/connection/demo/contract.test.ts src/api/services/versions.test.ts
```

Expected: typecheck 无输出；jest 全部 PASS。

- [ ] **Step 6: 门禁并提交**

```bash
scripts/verify.sh --cacheDirectory E:/tmp/routelink-a/jest-cache
git add src/api/services/network.ts src/hooks/router-queries.ts src/widgets/read.ts "src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx" src/api/services/network.test.ts src/widgets/widgets.test.ts src/api/connection/demo/contract.test.ts
git commit -m "fix(app): no WAN rate instead of 0 bit/s when a device has no byte counters

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: 信号缺失（或 iwinfo 的 0 dBm）时视为未知

**Files:**
- Modify: `src/api/services/clients.ts:20-29,65-77,145-155`
- Modify: `src/api/services/agent-wifi.ts:23-30,128-129`
- Modify: `src/api/group/stations.ts:8-14`
- Modify: `src/features/wifi-tools/useGroupWifi.ts:88-89,183-185`
- Modify: `src/features/wifi-tools/monitor.ts:38-61`
- Modify: `src/features/devices/DeviceRow.tsx:43`、`src/features/devices/DeviceDetail.tsx:99,124,160`、`src/app/(tabs)/(overview,devices,wireless,network,more)/devices/intruders.tsx:394`
- Test: `src/api/services/clients.test.ts`、`src/features/wifi-tools/monitor.test.ts`
- Create: `src/api/services/agent-wifi.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces: `Station.signal?: number`、`Client['wifi'].signal?: number`、`AgentStation.signal?: number`、`ApStation.signal?: number`、`StationNow.signal?: number`。`SignalRow.signal` 仍然是必填 `number`：`signalRows` 只列有信号读数的客户端。

- [ ] **Step 1: 写失败的测试**

`src/api/services/clients.test.ts`：import 列表里在 `parseNeighbors,` 后面加一行 `parseStations,`；在 `describe('parsers', () => {` 下第一行插入：

```ts
  it('leaves the signal unset when iwinfo has none (0 dBm or missing)', () => {
    const stations = parseStations({
      results: [
        { mac: 'AA:00:00:00:00:01', signal: 0, inactive: 10 },
        { mac: 'AA:00:00:00:00:02', inactive: 10 },
        { mac: 'AA:00:00:00:00:03', signal: -61, inactive: 10 },
      ],
    });
    expect(stations.map((s) => s.signal)).toEqual([undefined, undefined, -61]);
  });

```

新建 `src/api/services/agent-wifi.test.ts`：

```ts
import { parseStations } from './agent-wifi';

describe('parseStations (plugin)', () => {
  it('falls back to the average signal, and leaves it unset without either', () => {
    const r = parseStations({
      stations: [
        { mac: 'aa:00:00:00:00:01', ifname: 'phy1-ap0', signal: -50, signal_avg: -52 },
        { mac: 'aa:00:00:00:00:02', ifname: 'phy1-ap0', signal_avg: -58 },
        { mac: 'aa:00:00:00:00:03', ifname: 'phy1-ap0' },
      ],
    });
    expect(r.stations.map((s) => s.signal)).toEqual([-50, -58, undefined]);
  });
});
```

`src/features/wifi-tools/monitor.test.ts`：在 `describe('signalRows', () => {` 下第一行插入：

```ts
  it('leaves out clients whose driver reports no signal', () => {
    const blind = client('Printer', 'AA:00:00:00:00:07', { wifi: { ifname: 'phy0-ap0', ssid: 'Home', band: '2.4G' } });
    expect(signalRows([...clients, blind]).map((r) => r.name)).toEqual(['TV', 'Phone', 'Laptop']);
  });

```

- [ ] **Step 2: 跑测试，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/clients.test.ts src/api/services/agent-wifi.test.ts src/features/wifi-tools/monitor.test.ts`
Expected: FAIL。clients 收到 `[0, 0, -61]`；插件收到 `[-50, -58, 0]`；monitor 的列表里多了 `Printer`（jest 不做类型检查，测试能跑起来）。

- [ ] **Step 3: 改解析层**

`src/api/services/clients.ts`，`Station` 的 `signal` 和 `Client.wifi` 的 `signal` 都改成：

```ts
  /** dBm; unset when the driver reports none. */
  signal?: number;
```

（`Client.wifi` 里那一处缩进 4 格。）`parseStations` 前加一个函数，并改它的 `signal` 一行：

```ts
/** iwinfo puts 0 dBm where the driver gives no signal: that is no reading, not a perfect one. */
const dbm = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v < 0 ? v : undefined);

export function parseStations(raw: { results?: Record<string, unknown>[] } | undefined): Station[] {
  return (raw?.results ?? []).map((s) => ({
    mac: String(s.mac),
    signal: dbm(s.signal),
```

`src/api/services/agent-wifi.ts`，`AgentStation` 里：

```ts
  /** dBm; unset when the driver reports none. */
  signal?: number;
```

`parseStations` 里两行改成：

```ts
        // Left out when the driver does not report it: the average, else unknown.
        signal: maybe(s.signal) ?? maybe(s.signal_avg),
```

`src/api/group/stations.ts`，`ApStation` 里：

```ts
  /** dBm; unset when the driver reports none. */
  signal?: number;
```

`src/features/wifi-tools/useGroupWifi.ts`，`StationNow` 里：

```ts
  /** dBm; unset when the driver reports none. */
  signal?: number;
```

`useLiveStation` 里构造 `sample` 的那一行（`LiveSample.signal` 本来就是 `number | null`）改成：

```ts
        ? {
            t: r.now,
            signal: r.station.signal ?? null,
            txRate: r.station.txRate ?? null,
            rxRate: r.station.rxRate ?? null,
          }
```

- [ ] **Step 4: 改 `src/features/wifi-tools/monitor.ts` 的 `signalRows`**（整个函数和它的注释换成下面这样）

```ts
/**
 * Online clients with fresh Wi-Fi details (clients of an AP that does not answer have none) and a signal
 * reading: a client whose driver reports no signal has nothing to grade.
 */
export function signalRows(clients: readonly Client[], phoneIp?: string | null): SignalRow[] {
  const phone = findPhone(clients, phoneIp);
  return clients.flatMap((c) => {
    const wifi = c.wifi;
    const signal = wifi?.signal;
    if (!c.online || !wifi || signal === undefined) return [];
    return [
      {
        mac: c.mac,
        name: c.name,
        client: c,
        signal,
        noise: wifi.noise,
        snr: snrOf(signal, wifi.noise),
        grade: gradeSignal(signal, wifi.noise),
        bars: signalBars(signal),
        rxRate: wifi.rxRate,
        txRate: wifi.txRate,
        band: wifi.band,
        ssid: wifi.ssid,
        apId: c.ap?.routerId,
        apName: c.ap?.name,
        connectedSec: wifi.connectedSec,
        isPhone: c.mac === phone?.mac,
      },
    ];
  });
}
```

- [ ] **Step 5: 改界面**（`tsc` 只会报前两处；后三处是模板字符串，不改会显示"undefined dBm"）

`src/features/devices/DeviceRow.tsx:43`：

```tsx
          {client.wifi?.signal !== undefined && client.online ? <SignalBars dbm={client.wifi.signal} /> : null}
```

`src/features/devices/DeviceDetail.tsx:99`：

```tsx
            {wifi?.signal !== undefined && client.online ? <SignalBars dbm={wifi.signal} size={14} /> : null}
```

`src/features/devices/DeviceDetail.tsx:124`：

```tsx
              value: wifi?.signal !== undefined && client.online ? `${wifi.signal} dBm` : undefined,
```

`src/features/devices/DeviceDetail.tsx:160`：

```tsx
            value={client.online && wifi.signal !== undefined ? `${wifi.signal} dBm` : undefined}
```

`src/app/(tabs)/(overview,devices,wireless,network,more)/devices/intruders.tsx:394`（已有"信号未知"文案，中英文都在）：

```tsx
          c.wifi?.signal !== undefined ? `${c.wifi.signal} dBm` : t('wifitools:intruders.signalUnknown'),
```

其余用到信号的地方已经按可选处理，不用改：`src/api/group/merge.ts`（原样传递）、`src/ai/tools.ts`（`signal_dbm` 为 `undefined` 时 JSON 里没有）、`src/features/diagnostics/diagnose.ts`（`signal?: number`）、`wireless/tools/signal/[mac].tsx`（`station?.signal ?? wifi?.signal` 再判断 `!== undefined`）、`byWeakest`（未知排最后）。

- [ ] **Step 6: 查漏**

```bash
npm run -s typecheck
git grep -nE '\$\{[^}]*\.signal\} dBm' -- src
```

Expected: typecheck 无输出；`git grep` 列出 5 行：Step 5 改过的三处（`intruders.tsx`、`DeviceDetail.tsx` 两处，都已先判断 `!== undefined`）、`src/features/wifi-tools/SignalChart.tsx`（在 `point.signal === null` 的分支之外，已判断）和 `src/app/(tabs)/(overview,devices,wireless,network,more)/wireless/scan.tsx`（周边网络扫描，信号来自 `wireless.ts` 的必填字段，范围外，见 §0.10）。

- [ ] **Step 7: 跑测试，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/api/services/clients.test.ts src/api/services/agent-wifi.test.ts src/features/wifi-tools src/api/group src/features/devices src/features/diagnostics src/features/roaming src/api/connection/demo/wifi.contract.test.ts`
Expected: 全部 PASS（实测除契约测试外 30 个文件、250 个测试）。

- [ ] **Step 8: 演示模式看一眼**（可选，有开发版时）

`npm start` 进演示路由器：设备列表、设备详情、信号监测页、"谁在蹭网"页的信号显示和之前一样（演示数据都有信号），没有出现"undefined"。

- [ ] **Step 9: 门禁并提交**

```bash
scripts/verify.sh --cacheDirectory E:/tmp/routelink-a/jest-cache
git add src/api/services/clients.ts src/api/services/agent-wifi.ts src/api/group/stations.ts src/features/wifi-tools/useGroupWifi.ts src/features/wifi-tools/monitor.ts src/features/devices/DeviceRow.tsx src/features/devices/DeviceDetail.tsx "src/app/(tabs)/(overview,devices,wireless,network,more)/devices/intruders.tsx" src/api/services/clients.test.ts src/api/services/agent-wifi.test.ts src/features/wifi-tools/monitor.test.ts
git commit -m "fix(app): treat a missing (or iwinfo 0 dBm) Wi-Fi signal as unknown

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: 收尾

- [ ] **Step 1: 整体门禁**

Run: `scripts/verify.sh --cacheDirectory E:/tmp/routelink-a/jest-cache`
Expected: `verify: ok`（在 2026-12-30 的代码上实测：eslint 零警告，207 个测试文件、2019 个测试全部通过）。

- [ ] **Step 2: 卫生测试再跑一次**（确认三次提交和本计划文件本身都没有引入新命中）

Run: `npx jest --cacheDirectory E:/tmp/routelink-a/jest-cache src/repo-hygiene.test.ts`
Expected: `Tests: 6 passed`。

- [ ] **Step 3: 清理** `rm -rf E:/tmp/routelink-a`

- [ ] **Step 4: 交给用户**：报告分支名和四个提交；**不推送、不开 PR**，等用户说了再做。PR 描述里写明 §0.2（演示网段进白名单）和 §0.4（维护者邮箱进白名单）需要用户确认，并列出 §0.10 的范围外问题。

---

## 4. 自查

- 设计 §A 仓库卫生：四条规则（MAC、私网、个人路径、邮箱）→ Task 1 Step 1；跳过图片、字体、锁文件、`*.generated.ts` → `SKIP`；现有命中改虚构值或进白名单并注明原因 → §1 + Task 1 Step 3；`noreply@anthropic.com` 署名 → 白名单。
- 设计 §A 不编造数据：CPU（负载）、内存 → Task 2；温度 → Task 2 Step 1 固定现状；WAN 速率 → Task 3；信号 → Task 4；"界面显示 —" → 资源卡片显示"—"，`InfoGrid` 类界面按现有约定不显示该项，信号格不画。
- 设计 §测试：纯函数 jest 覆盖 ✓；演示契约测试——本计划没有新增服务调用，只改了一处现有断言 ✓；i18n——没有新字符串，改的那处示例地址中英文同时改，`i18n.test.ts` 在 Task 1 Step 4 里跑 ✓；每个 PR 过 `scripts/verify.sh` ✓。
- 类型一致：`memoryShare`、`loadRatio` 在 Task 2 定义，只在 Task 2 里被使用；`DeviceCounters.rx?/tx?` 只在 Task 3；各个 `signal?` 只在 Task 4。Task 2 和 Task 3 都改 `src/widgets/read.ts`，行不重叠，按顺序做不冲突。
