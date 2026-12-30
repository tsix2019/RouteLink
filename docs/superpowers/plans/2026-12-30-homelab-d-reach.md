# 访问诊断（设备 + 域名连通性）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 设计文档：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"设计"），本计划对应 §D，以及 §0 总体和"测试"两节里与 D 有关的部分。
> 其他子项目（A、B、C、E、F、G）各有自己的计划和 PR，这里不碰。

**Goal:** 回答"这台设备为什么打不开某个网站"：设备详情和网络诊断里输入域名，App 在路由器上只读地查设备状态、DNS、连接、代理和出口，逐步给出结论和依据，可以分享成文本。

**Architecture:** 数据在 `src/api/services/reach.ts`（`collectReach` 收集 `ReachFacts`，用到的底层能力分别加在 `conntrack.ts`、`diag.ts`、`proxy/openclash.ts`）；判断在 `src/features/diagnostics/reach.ts`（纯函数 `diagnoseReach`）；文案和分享在 `src/features/diagnostics/reach-present.ts`；界面是 `network/diagnostics/reach.tsx`，入口在设备详情和"网络 → 诊断"。演示路由器（`src/api/connection/demo/`）补上对应的数据，契约测试覆盖。

**Tech Stack:** Expo SDK 57 / React Native 0.86、TypeScript、React Query、i18next、jest-expo + @testing-library/react-native。路由器侧只用 rpcd `file exec`、uci、LuCI 的 `luci getConntrackList`、插件 `routelink dns` / `quotas`，不改 routelinkd。

## Global Constraints

- 设计 §0："只借思路和阈值，不搬代码；实现照 RouteLink 现有分层（界面 → hooks → `src/api/services` → 协议 → `RouterConnection`），每项都要有演示模式实现（`src/api/connection/demo/`）和中英文字符串。"
- 设计 §0："每个子项目单独计划、单独 PR。" D 的依赖："无（插件可选）"。
- 设计 §D："只读，不改配置。"
- 设计 §D：结论"取第一个 `bad`，没有 `bad` 再取第一个 `warn`"；每步 `{ id, status: ok | warn | bad | none, summary, evidence[] }`。
- 设计 §D 输入："域名按 `^(?i)[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))+$` 校验；用户贴 URL 时取主机名。"
- 设计"测试"："i18n：所有新字符串同时进 `en` 和 `zh-CN`，`i18n.test.ts` 把关。""每个 PR 过 `scripts/verify.sh`。""演示连接的契约测试（`demo/*.contract.test.ts`）覆盖新增调用。"
- CLAUDE.md：界面不直接调 ubus，services 不知道界面；任何新的 service 调用都要有演示实现；`src/i18n/locales/{en,zh-CN}/<namespace>.json` 键完全相同、没有空串、`{{变量}}` 一致；代码注释和文档用英文（本计划正文用中文）；`scripts/verify.sh` 里 lint 是 `--max-warnings 0`；仓库里不放真实路由器数据、地址和密码（测试里只用文档地址 `192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`、`192.168.8.x` / `192.168.1.x` 和虚构 MAC）。
- Expo / RN API：本计划不新增 Expo 包、不用新的 RN API；若要改动 Expo API，先查 `https://docs.expo.dev/versions/v57.0.0/`。
- 磁盘：缓存和临时文件放 E 盘。跑测试前 `export TMP=E:/tmp/routelink-reach TEMP=E:/tmp/routelink-reach`，jest 加 `--cacheDirectory E:/tmp/routelink-reach/jest`；做完删掉 `E:/tmp/routelink-reach`。
- 不碰 Docker 测试路由器（本计划不需要真机或容器）。
- 提交只在本工作树分支上做，**不推送**（用户要求"不默认推送"）；提交信息结尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

---

## 0. 和设计不同的决定

1. **出口的 HTTPS 检查不放进 `runTool`**。`runTool` 只跑 LuCI 诊断 ACL 里的 ping / traceroute / nslookup，`Tool` 联合类型同时决定诊断工具页的分段按钮；OpenWrt 默认也不带 curl。新函数 `httpProbe(conn, host)` 放在 `services/diag.ts` 里 `runTool` 旁边：先 `/usr/bin/curl -sI -o /dev/null -w '%{http_code}' --max-time 8 https://<host>/`，没有 curl（调用失败或退出码 ≥ 126）再用默认就有的 `/bin/uclient-fetch --spider -T 8 https://<host>/`，两者都没有时报"没检查"。ping 仍然用 `runTool(conn, 'ping', host, { count: 3 })`。
2. **"回包字节为 0"需要原始连接表**。LuCI 的 `getConntrackList` 把两个方向的字节加在一起（`conntrack.ts` 的注释"Both directions"），看不出有没有回包。新函数 `getDeviceConntrack(conn, ip)` 用 `file exec /bin/grep -F "src=<ip> " /proc/net/nf_conntrack` 只取这台设备的行，解析两个方向的字节和 `[UNREPLIED]` 标记（关了 conntrack 计数时只靠这个标记）。只核对 IPv4（`nf_conntrack` 里的 IPv6 是不压缩的写法，和 DNS 应答对不上）。读不了时退回 `getConntrackList`，这时只能说"有连接，看不出有没有回应"（`none`）。
3. **"暂停 / 拉黑 / 家长控制"的判定**：
   - 暂停 = 设备页的"禁止上网"（`Client.isBlocked`，即 `RouteLink: block <MAC>` 防火墙规则）。
   - 拉黑 = 主路由 `wireless` 配置里的 MAC 过滤（`parseMacFilters`）：`deny` 列表里有它，或 `allow` 列表里没有它；有线设备不看。只读主路由，网络组里 AP 的过滤不读。设备在线时只作为依据（它显然连上了），离线时才是结论。
   - 家长控制 = `parseSchedules(uci firewall)` 里这台设备启用的时段，用 `system info` 的 `localtime`（路由器本地秒数，按 UTC 读，和 `devices/schedule.tsx` 一致）判断现在是否在时段内。
   - 配额 = 插件开着 `quotas` 模块时 `agentQuotas`：`exceeded` 且动作是断网 → `bad`，动作是限速 → `warn`。
   - 限速 = 插件开着 `limits` 模块时 `getRules` 里这台设备启用的限速规则，现在在生效时段内 → `warn`。
4. **DNS 没人查过时用路由器的 nslookup 判断**。设计只规定"这台设备没有记录、其他设备有"标 `none`。这里另外规定：谁都没有记录（或没有插件 / 没开 DNS 记录）时，按路由器自己的 nslookup 判断，并用单独的文案说明"这是路由器自己的解析"。nslookup 总是跑一次：既作为依据，也在设备没有记录时提供第 3 步要找的地址。
5. **FakeIP**（`198.18.0.0/15`）：有代理在运行时是 `ok`（交给代理），没有代理在运行时是 `warn`。
6. **代理节点延迟**用代理插件上次测得的值（`listNodes`，不新测）；超时（`null`）判 `bad`，超过 1000 ms 判 `warn`；这台设备的这个域名的连接全部走 `DIRECT` 时不看节点。OpenClash 的 `connectionsFor` 里第一个链节点是 `REJECT…` 时判 `bad`。
7. **步骤的四种状态**按设计用 `ok | warn | bad | none`；画图标时映射到现有的 `StatusMark`（`bad` → `fail`，`none` → `skip`）。
8. **结论文案不带变量**（`summary` 是固定的键），数值都放在依据里：i18next 的类型检查对"带变量的动态键"很难写对，这样每个 `t()` 调用都能被 `tsc` 检查。
9. **入口**："网络诊断工具页加同一入口"落在"网络 → 诊断"分区（`DiagnosticsSection`）新加一行，并进页面搜索目录；诊断工具页本身（ping / traceroute / nslookup 的表单）不动。
10. **设备列表**用主路由的 `getClients`（不是网络组合并后的列表）：在线状态、IP、禁止上网规则都在主路由上。
11. **时间窗口**用手机时钟（和一键诊断 `diagnose.ts` 一样），30 分钟前到现在。
12. **演示**：演示路由器对 `Pixel-9`（DNS 被拦截）和 `MacBook-Air`（正常）在"带 MAC、按域名搜索"的 DNS 查询里，为任何被查询的域名补两次最近的查询记录；`MacBook-Air` 另有一条发往 `198.51.100.80:443`、有回包的连接。这样用户在演示模式里输入任意域名都能看到两种结果。

## 1. 文件

| 文件 | 改动 | 职责 |
|---|---|---|
| `src/api/services/conntrack.ts` | 改 | 新增 `RawConntrack`、`parseNfConntrack`、`getDeviceConntrack` |
| `src/api/services/diag.ts` | 改 | 新增 `HttpError`、`HttpProbe`、`httpProbe` |
| `src/api/services/proxy/types.ts` | 改 | `ProxyConnection`；`ProxyService.connectionsFor?` |
| `src/api/services/proxy/openclash.ts` | 改 | `parseClashConnections`、`connectionsFor` |
| `src/api/services/reach.ts` | 新 | 输入校验、`ReachFacts` 类型、`collectReach` 和几个纯辅助函数 |
| `src/features/diagnostics/reach.ts` | 新 | 纯判断 `diagnoseReach` 和各步 `judge*` |
| `src/features/diagnostics/reach-present.ts` | 新 | 图标状态、标题、结论、依据、分享文本 |
| `src/features/diagnostics/useReach.ts` | 新 | 运行一次诊断的 hook |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/network/diagnostics/reach.tsx` | 新 | 结果页（含选设备和输入域名） |
| `src/features/diagnostics/DiagnosticsSection.tsx` | 改 | "访问诊断"入口 |
| `src/features/devices/DeviceDetail.tsx` | 改 | "诊断访问…"一行和输入框 |
| `src/features/navigation/catalog.ts` | 改 | 页面搜索 |
| `src/i18n/locales/{en,zh-CN}/diagnostics.json`、`errors.json` | 改 | 文案 |
| `src/api/connection/demo/control.ts`、`connections.ts`、`proxy.ts`、`handlers.ts` | 改 | 演示数据 |
| 测试 | 新 / 改 | 见各任务 |

---

### Task 1: 原始连接表（谁连了谁、有没有回包）

**Files:**
- Modify: `src/api/services/conntrack.ts`（文件末尾追加）
- Test: `src/api/services/conntrack.test.ts`（文件末尾追加）

**Interfaces:**
- Consumes: `isIPv4` from `@/utils/net`
- Produces:
  - `interface RawConntrack { family: 4 | 6; protocol: string; timeout: number; state?: string; src: string; dst: string; sport?: number; dport?: number; origPackets?: number; origBytes?: number; replyPackets?: number; replyBytes?: number; unreplied: boolean; assured: boolean }`
  - `parseNfConntrack(text: string): RawConntrack[]`
  - `getDeviceConntrack(conn: RouterConnection, ip: string): Promise<RawConntrack[] | null>`（`null`：读不了；`[]`：没有）

- [ ] **Step 1: 写失败的测试**

在 `src/api/services/conntrack.test.ts` 顶部的 import 改为：

```ts
import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import {
  getConnections,
  getDeviceConntrack,
  groupBySource,
  parseConntrack,
  parseNfConntrack,
  ReverseDns,
} from './conntrack';
```

文件末尾追加：

```ts
const NF = [
  'ipv4     2 tcp      6 7438 ESTABLISHED src=192.168.8.102 dst=198.51.100.80 sport=52344 dport=443 packets=40 bytes=4600 src=198.51.100.80 dst=203.0.113.45 sport=443 dport=52344 packets=120 bytes=179400 [ASSURED] mark=0 zone=0 use=2',
  'ipv4     2 tcp      6 98 SYN_SENT src=192.168.8.102 dst=198.51.100.81 sport=52345 dport=443 packets=3 bytes=180 [UNREPLIED] src=198.51.100.81 dst=203.0.113.45 sport=443 dport=52345 packets=0 bytes=0 mark=0 zone=0 use=2',
  'ipv4     2 udp      17 25 src=192.168.8.102 dst=198.51.100.82 sport=5000 dport=443 [UNREPLIED] src=198.51.100.82 dst=203.0.113.45 sport=443 dport=5000 mark=0 zone=0 use=2',
  'garbage line',
].join('\n');

describe('parseNfConntrack', () => {
  it('reads both directions, the state and the flags', () => {
    const list = parseNfConntrack(NF);
    expect(list).toHaveLength(3);
    expect(list[0]).toEqual({
      family: 4,
      protocol: 'tcp',
      timeout: 7438,
      state: 'ESTABLISHED',
      src: '192.168.8.102',
      dst: '198.51.100.80',
      sport: 52344,
      dport: 443,
      origPackets: 40,
      origBytes: 4600,
      replyPackets: 120,
      replyBytes: 179400,
      unreplied: false,
      assured: true,
    });
    expect(list[1]).toMatchObject({ state: 'SYN_SENT', unreplied: true, replyBytes: 0 });
    // Accounting off: no counters, only the flag.
    expect(list[2]).toMatchObject({ protocol: 'udp', state: undefined, unreplied: true, replyBytes: undefined });
  });
});

describe('getDeviceConntrack', () => {
  it('greps the device’s lines out of /proc/net/nf_conntrack', async () => {
    const conn = new FixtureConnection('none').override('file.exec', ok({ code: 0, stdout: NF }));
    expect(await getDeviceConntrack(conn, '192.168.8.102')).toHaveLength(3);
    expect(conn.calls[0].params).toEqual({
      command: '/bin/grep',
      params: ['-F', 'src=192.168.8.102 ', '/proc/net/nf_conntrack'],
    });
  });

  it('reads grep’s "no match" as no connections and a refusal as unknown', async () => {
    const none = new FixtureConnection('none').override('file.exec', ok({ code: 1, stdout: '' }));
    expect(await getDeviceConntrack(none, '192.168.8.102')).toEqual([]);
    const denied = new FixtureConnection('none').override('file.exec', fail('PERMISSION_DENIED', 'file.exec'));
    expect(await getDeviceConntrack(denied, '192.168.8.102')).toBeNull();
    const quiet = new FixtureConnection('none');
    expect(await getDeviceConntrack(quiet, 'fd00::5')).toBeNull();
    expect(quiet.calls).toHaveLength(0);
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/services/conntrack.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，`parseNfConntrack` / `getDeviceConntrack` 不是导出的函数（TS 报 "has no exported member"）。

- [ ] **Step 3: 实现**

在 `src/api/services/conntrack.ts` 顶部加 import：

```ts
import { isIPv4 } from '@/utils/net';
```

文件末尾追加：

```ts
/** One line of /proc/net/nf_conntrack: the original direction, the reply direction and the flags. */
export interface RawConntrack {
  family: 4 | 6;
  protocol: string;
  /** Seconds until the entry expires. */
  timeout: number;
  /** TCP state (ESTABLISHED, SYN_SENT, …); undefined for other protocols. */
  state?: string;
  src: string;
  dst: string;
  sport?: number;
  dport?: number;
  /** Counters exist only with nf_conntrack_acct on. */
  origPackets?: number;
  origBytes?: number;
  replyPackets?: number;
  replyBytes?: number;
  /** Nothing came back yet. */
  unreplied: boolean;
  assured: boolean;
}

const numOrUndefined = (v: string | undefined) => (v === undefined || !/^\d+$/.test(v) ? undefined : Number(v));

/**
 * The kernel's own table, which, unlike `luci getConntrackList`, keeps the two directions apart:
 * "ipv4 2 tcp 6 7438 ESTABLISHED src=… dst=… sport=… dport=… packets=… bytes=… src=… … [ASSURED] …".
 */
export function parseNfConntrack(text: string): RawConntrack[] {
  const out: RawConntrack[] = [];
  for (const line of text.split('\n')) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 6 || (tokens[0] !== 'ipv4' && tokens[0] !== 'ipv6')) continue;
    const sides: Record<string, string>[] = [{}, {}];
    let side = -1;
    let state: string | undefined;
    for (const token of tokens.slice(5)) {
      const eq = token.indexOf('=');
      if (eq < 0) {
        if (side < 0 && /^[A-Z_]+$/.test(token)) state = token;
        continue;
      }
      const key = token.slice(0, eq);
      if (key === 'src') side++;
      if (side >= 0 && side < 2 && !(key in sides[side])) sides[side][key] = token.slice(eq + 1);
    }
    const [orig, reply] = sides;
    if (!orig.src || !orig.dst) continue;
    out.push({
      family: tokens[0] === 'ipv6' ? 6 : 4,
      protocol: tokens[2],
      timeout: Number(tokens[4]) || 0,
      state,
      src: orig.src,
      dst: orig.dst,
      sport: numOrUndefined(orig.sport),
      dport: numOrUndefined(orig.dport),
      origPackets: numOrUndefined(orig.packets),
      origBytes: numOrUndefined(orig.bytes),
      replyPackets: numOrUndefined(reply.packets),
      replyBytes: numOrUndefined(reply.bytes),
      unreplied: tokens.includes('[UNREPLIED]'),
      assured: tokens.includes('[ASSURED]'),
    });
  }
  return out;
}

/**
 * The connections a LAN device opened (IPv4), read on the router with grep so only its lines travel.
 * Null when the table cannot be read (no permission for `file exec`, no procfs); grep's exit code 1 means
 * no line matched.
 */
export async function getDeviceConntrack(conn: RouterConnection, ip: string): Promise<RawConntrack[] | null> {
  if (!isIPv4(ip)) return null;
  try {
    const r = await conn.call<{ code?: number; stdout?: string }>(
      'file',
      'exec',
      { command: '/bin/grep', params: ['-F', `src=${ip} `, '/proc/net/nf_conntrack'] },
      { timeoutMs: 15_000 },
    );
    const code = r.code ?? 0;
    if (code === 1) return [];
    return code === 0 ? parseNfConntrack(r.stdout ?? '') : null;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/api/services/conntrack.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: PASS（原有的和新加的 3 个都通过）。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/conntrack.ts src/api/services/conntrack.test.ts
git commit -m "feat(diag): read a device's connections with both directions from nf_conntrack

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: 路由器自己访问 HTTPS（`httpProbe`）

**Files:**
- Modify: `src/api/services/diag.ts`（文件末尾追加）
- Test: `src/api/services/diag.test.ts`（文件末尾追加）

**Interfaces:**
- Consumes: `isValidTarget` from `@/features/diagnostics/tools`（diag.ts 已导入）、`ActionError`
- Produces:
  - `type HttpError = 'resolve' | 'connect' | 'timeout' | 'tls' | 'other'`
  - `type HttpProbe = { ran: false } | { ran: true; tool: 'curl' | 'uclient-fetch'; ok: boolean; status?: number; error?: HttpError; detail?: string; ms: number }`
  - `httpProbe(conn: RouterConnection, host: string, now?: () => number): Promise<HttpProbe>`（`host` 不合法时抛 `ActionError('target-invalid')`）

- [ ] **Step 1: 写失败的测试**

`src/api/services/diag.test.ts` 顶部 import 改为：

```ts
import { FixtureConnection, fail, ok } from '../../../test/fixture-connection';
import type { UbusResult } from '../ubus/types';
import { httpProbe, runTool } from './diag';
```

文件末尾追加：

```ts
describe('httpProbe', () => {
  /** Answers `file exec` by command; commands not listed are refused like a missing ACL. */
  const exec = (answers: Record<string, UbusResult>) =>
    new FixtureConnection('none').override(
      'file.exec',
      (call) => answers[String(call.params?.command)] ?? fail('PERMISSION_DENIED', 'file.exec'),
    );
  const clock = () => {
    let t = 0;
    return () => (t += 100);
  };

  it('asks curl for the status code of the site', async () => {
    const conn = exec({ '/usr/bin/curl': ok({ code: 0, stdout: '301' }) });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'curl',
      ok: true,
      status: 301,
      ms: 100,
    });
    expect(conn.calls[0].params).toEqual({
      command: '/usr/bin/curl',
      params: ['-sI', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', 'https://www.example.com/'],
    });
  });

  it('names curl’s failures', async () => {
    const conn = exec({ '/usr/bin/curl': ok({ code: 28, stdout: '000' }) });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'curl',
      ok: false,
      error: 'timeout',
      detail: 'curl exit 28',
      ms: 100,
    });
  });

  it('falls back to uclient-fetch without curl; an HTTP error still means the site answered', async () => {
    const conn = exec({
      '/usr/bin/curl': ok({ code: 127, stdout: '' }),
      '/bin/uclient-fetch': ok({ code: 8, stderr: 'Connecting to 198.51.100.7:443\nHTTP error 404\n' }),
    });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'uclient-fetch',
      ok: true,
      status: 404,
      ms: 100,
    });
    expect(conn.calls[1].params).toEqual({
      command: '/bin/uclient-fetch',
      params: ['--spider', '-T', '8', 'https://www.example.com/'],
    });
  });

  it('reports what uclient-fetch says when the site does not answer', async () => {
    const conn = exec({
      '/bin/uclient-fetch': ok({
        code: 4,
        stderr: 'Connecting to 198.51.100.7:443\nConnection error: Connection timed out\n',
      }),
    });
    expect(await httpProbe(conn, 'www.example.com', clock())).toEqual({
      ran: true,
      tool: 'uclient-fetch',
      ok: false,
      error: 'timeout',
      detail: 'Connection error: Connection timed out',
      ms: 100,
    });
  });

  it('did not run without either tool, and refuses bad hosts', async () => {
    expect(await httpProbe(exec({}), 'www.example.com')).toEqual({ ran: false });
    await expect(httpProbe(exec({}), '-k example.com')).rejects.toThrow('target-invalid');
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/services/diag.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，`httpProbe` 没有导出。

- [ ] **Step 3: 实现**

`src/api/services/diag.ts` 末尾追加：

```ts
// ---- the router's own HTTPS request (design D, step 5) ----

export type HttpError = 'resolve' | 'connect' | 'timeout' | 'tls' | 'other';

export type HttpProbe =
  | { ran: false }
  | {
      ran: true;
      tool: 'curl' | 'uclient-fetch';
      /** The site answered (any HTTP status). */
      ok: boolean;
      status?: number;
      error?: HttpError;
      /** What the tool said, for the evidence line. */
      detail?: string;
      ms: number;
    };

/** curl's --max-time and uclient-fetch's -T; the ubus call waits a little longer. */
const HTTP_SECONDS = 8;
const CURL_ERRORS: Record<number, HttpError> = {
  6: 'resolve',
  7: 'connect',
  28: 'timeout',
  35: 'tls',
  51: 'tls',
  58: 'tls',
  60: 'tls',
  77: 'tls',
};
const FETCH_PROGRESS = /^(Downloading|Connecting|Writing to|Download completed|Redirected)/;

type ExecOutput = { code: number; stdout: string; stderr: string };

/** Null when the command is missing or not allowed: that says nothing about the site. */
async function execOrNull(conn: RouterConnection, command: string, params: string[]): Promise<ExecOutput | null> {
  try {
    const r = await conn.call<{ code?: number; stdout?: string; stderr?: string }>(
      'file',
      'exec',
      { command, params },
      { timeoutMs: (HTTP_SECONDS + 7) * 1000 },
    );
    const code = r.code ?? 0;
    return code >= 126 ? null : { code, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  } catch {
    return null;
  }
}

/** The last line of uclient-fetch's messages that is not progress (as routelinkd's notify.c reads it). */
function fetchMessage(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !FETCH_PROGRESS.test(l));
  return lines[lines.length - 1] ?? '';
}

function classifyFetch(message: string): HttpError {
  if (/timed? ?out/i.test(message)) return 'timeout';
  if (/resolve|bad address|host not found/i.test(message)) return 'resolve';
  if (/ssl|tls|certificate/i.test(message)) return 'tls';
  if (/connect|refused|unreachable|hung up/i.test(message)) return 'connect';
  return 'other';
}

/**
 * One HTTPS request from the router to the site's root. curl when installed, else uclient-fetch, which
 * OpenWrt ships by default; neither is in LuCI's diagnostics ACL, so other logins than root get `ran: false`.
 */
export async function httpProbe(
  conn: RouterConnection,
  host: string,
  now: () => number = Date.now,
): Promise<HttpProbe> {
  if (!isValidTarget(host)) throw new ActionError('target-invalid');
  const url = `https://${host.trim()}/`;
  let started = now();
  const curl = await execOrNull(conn, '/usr/bin/curl', [
    '-sI',
    '-o',
    '/dev/null',
    '-w',
    '%{http_code}',
    '--max-time',
    String(HTTP_SECONDS),
    url,
  ]);
  if (curl) {
    const ms = now() - started;
    const status = Number(curl.stdout.trim());
    if (curl.code === 0) return { ran: true, tool: 'curl', ok: true, ...(status > 0 ? { status } : {}), ms };
    return {
      ran: true,
      tool: 'curl',
      ok: false,
      error: CURL_ERRORS[curl.code] ?? 'other',
      detail: `curl exit ${curl.code}`,
      ms,
    };
  }
  started = now();
  const fetched = await execOrNull(conn, '/bin/uclient-fetch', ['--spider', '-T', String(HTTP_SECONDS), url]);
  if (!fetched) return { ran: false };
  const ms = now() - started;
  const http = /HTTP error (\d{3})/.exec(fetched.stderr);
  if (fetched.code === 0 || http) {
    return { ran: true, tool: 'uclient-fetch', ok: true, ...(http ? { status: Number(http[1]) } : {}), ms };
  }
  const message = fetchMessage(fetched.stderr);
  return {
    ran: true,
    tool: 'uclient-fetch',
    ok: false,
    error: classifyFetch(message),
    detail: message || `exit ${fetched.code}`,
    ms,
  };
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/api/services/diag.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: PASS（7 个）。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/diag.ts src/api/services/diag.test.ts
git commit -m "feat(diag): HTTPS check from the router with curl or uclient-fetch

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: OpenClash 按域名列出连接（`connectionsFor`）

**Files:**
- Modify: `src/api/services/proxy/types.ts`（`ProxyNodes` 之后加类型；`ProxyService` 加可选方法）
- Modify: `src/api/services/proxy/openclash.ts`（解析函数、方法、导出对象）
- Test: `src/api/services/proxy/proxy.test.ts`（`describe('OpenClash')` 内追加）

**Interfaces:**
- Produces:
  - `interface ProxyConnection { host: string; sourceIp?: string; destinationIp?: string; network?: string; chains: string[]; rule?: string; rulePayload?: string; upload: number; download: number }`（`chains` 第一个是实际节点，最后一个是最外层的组，和 Clash 控制器一致）
  - `ProxyService.connectionsFor?(conn: RouterConnection, host: string): Promise<ProxyConnection[]>`
  - `parseClashConnections(raw: unknown, host: string): ProxyConnection[]`（`host` 本身或其子域名，大小写不敏感）

- [ ] **Step 1: 写失败的测试**

`proxy.test.ts` 的 openclash import 改为：

```ts
import {
  controllerArgs,
  controllerOf,
  currentNode,
  openclash,
  parseClashConnections,
  parseCurl,
  parseProxies,
} from './openclash';
```

在 `describe('OpenClash', () => {` 块里、最后一个 `it` 之后追加：

```ts
  const CONNECTIONS = {
    downloadTotal: 1,
    uploadTotal: 1,
    connections: [
      {
        id: 'a',
        metadata: { network: 'tcp', sourceIP: '192.168.8.102', destinationIP: '198.51.100.81', host: 'github.com' },
        upload: 100,
        download: 2000,
        chains: ['HK 01', 'Auto', 'Proxy'],
        rule: 'DomainSuffix',
        rulePayload: 'github.com',
      },
      {
        id: 'b',
        metadata: { network: 'tcp', sourceIP: '192.168.8.104', destinationIP: '198.51.100.82', host: 'API.github.com' },
        upload: 1,
        download: 2,
        chains: ['DIRECT'],
        rule: 'Match',
        rulePayload: '',
      },
      {
        id: 'c',
        metadata: { network: 'udp', sourceIP: '192.168.8.104', destinationIP: '198.51.100.83', host: 'notgithub.com' },
        chains: ['REJECT'],
      },
      { id: 'd', metadata: { sourceIP: '192.168.8.104', destinationIP: '198.51.100.84', host: '' }, chains: ['DIRECT'] },
    ],
  };

  it('picks the controller’s connections of a host and its subdomains', () => {
    expect(parseClashConnections(CONNECTIONS, 'GitHub.com')).toEqual([
      {
        host: 'github.com',
        sourceIp: '192.168.8.102',
        destinationIp: '198.51.100.81',
        network: 'tcp',
        chains: ['HK 01', 'Auto', 'Proxy'],
        rule: 'DomainSuffix',
        rulePayload: 'github.com',
        upload: 100,
        download: 2000,
      },
      {
        host: 'api.github.com',
        sourceIp: '192.168.8.104',
        destinationIp: '198.51.100.82',
        network: 'tcp',
        chains: ['DIRECT'],
        rule: 'Match',
        upload: 1,
        download: 2,
      },
    ]);
    expect(parseClashConnections({}, 'github.com')).toEqual([]);
  });

  it('asks the controller for /connections', async () => {
    const conn = new MockConnection({
      'uci.get': () => ({ values: { config: sec('config', 'openclash', { enable: '1', cn_port: '9090' }) } }),
      'file.exec': () => ({ code: 0, stdout: `${JSON.stringify(CONNECTIONS)}\n200` }),
    });
    const list = await openclash.connectionsFor!(conn, 'github.com');
    expect(list.map((c) => c.host)).toEqual(['github.com', 'api.github.com']);
    expect(conn.execs()).toEqual(['/usr/bin/curl -s -m 8 -X GET -w \n%{http_code} http://127.0.0.1:9090/connections']);
  });
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/services/proxy/proxy.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，`parseClashConnections` 没有导出。

- [ ] **Step 3: 实现**

`src/api/services/proxy/types.ts`，在 `export interface ProxyNodes { … }` 之后加：

```ts
/** A live connection as the proxy core sees it (OpenClash's controller), for the site access check. */
export interface ProxyConnection {
  /** The domain the client asked for (sniffed or from DNS). */
  host: string;
  sourceIp?: string;
  destinationIp?: string;
  network?: string;
  /** The node first, then the groups that chose it ("HK 01", "Auto", "Proxy"); "DIRECT" / "REJECT" too. */
  chains: string[];
  rule?: string;
  rulePayload?: string;
  /** bytes */
  upload: number;
  download: number;
}
```

`ProxyService` 接口里 `selectConfig?` 之后加：

```ts
  /** OpenClash: the core's connections to `host` and its subdomains (design D, step 4). */
  connectionsFor?(conn: RouterConnection, host: string): Promise<ProxyConnection[]>;
```

`src/api/services/proxy/openclash.ts`：从 `./types` 的 import 列表里加上 `type ProxyConnection`；在 `currentNode` 函数之后加：

```ts
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const bytes = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** `GET /connections`: the connections to `host` or one of its subdomains. */
export function parseClashConnections(raw: unknown, host: string): ProxyConnection[] {
  const want = host.toLowerCase();
  const list = (raw as { connections?: unknown } | null)?.connections;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): ProxyConnection[] => {
    const c = (item ?? {}) as Record<string, unknown>;
    const m = (c.metadata ?? {}) as Record<string, unknown>;
    const name = text(m.host)?.toLowerCase();
    if (!name || (name !== want && !name.endsWith(`.${want}`))) return [];
    return [
      {
        host: name,
        sourceIp: text(m.sourceIP),
        destinationIp: text(m.destinationIP),
        network: text(m.network),
        chains: Array.isArray(c.chains) ? c.chains.map(String) : [],
        rule: text(c.rule),
        rulePayload: text(c.rulePayload),
        upload: bytes(c.upload),
        download: bytes(c.download),
      },
    ];
  });
}
```

`selectConfig` 函数之后加：

```ts
async function connectionsFor(conn: RouterConnection, host: string): Promise<ProxyConnection[]> {
  const s = await load(conn);
  return parseClashConnections(await request(conn, controllerOf(s), 'GET', '/connections'), host);
}
```

导出对象 `export const openclash: ProxyService = { … }` 里 `selectConfig,` 之后加一行 `connectionsFor,`。

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/api/services/proxy/proxy.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/proxy/types.ts src/api/services/proxy/openclash.ts src/api/services/proxy/proxy.test.ts
git commit -m "feat(proxy): OpenClash connections of a host through the controller

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: 收集事实（`services/reach.ts`）

**Files:**
- Create: `src/api/services/reach.ts`
- Test: `src/api/services/reach.test.ts`

**Interfaces:**
- Consumes: Task 1 `getDeviceConntrack`、`RawConntrack`；Task 2 `httpProbe`、`HttpProbe`；Task 3 `ProxyConnection`、`ProxyService.connectionsFor`；现有 `getClients`、`agentDnsLog`、`agentQuotas`、`DnsRecord`、`QuotaState`、`getRules`、`WEEKDAYS`、`LimitRule`、`parseMacFilters`、`parseSchedules`、`activePeriod`、`getInterfaces`、`pickWan`、`runTool`、`getConnections`、`PROXY_SERVICES`、`ProxyGroup`、`ProxyPlugin`、`AgentInfo`、`NslookupResult`、`PingSummary`
- Produces（后面任务都用这些名字）：
  - `REACH_HOST: RegExp`、`BLOCKED_ANSWERS: readonly string[]`、`DNS_WINDOW_SEC = 1800`
  - `normalizeReachHost(input: string): string | null`
  - `isFakeIp(ip: string): boolean`、`matchesHost(name: string, host: string): boolean`
  - `interface Clock { weekday: number; minute: number }`、`clockOf(localtime: number | undefined): Clock | null`
  - `limitActive(r: LimitRule, clock: Clock | null): boolean`
  - `leafNode(groups: ProxyGroup[]): { node?: string; delayMs?: number | null }`
  - `targetsOf(dns: ReachDnsFacts): string[]`
  - 类型 `ReachInput`、`ReachDeviceFacts`、`ReachDnsFacts`、`ReachConn`、`ReachConnFacts`、`ReachProxyFacts`、`ReachEgressFacts`、`ReachFacts`（定义见下面代码）
  - `collectReach(conn: RouterConnection, input: ReachInput): Promise<ReachFacts>`；域名不合法抛 `ActionError('target-invalid')`，设备不在列表里抛 `ActionError('device-unknown')`

- [ ] **Step 1: 写失败的测试**

`src/api/services/reach.test.ts`：

```ts
import { FixtureConnection } from '../../../test/fixture-connection';
import type { DnsRecord } from './agent-control';
import type { LimitRule } from './agent-rules';
import type { ProxyGroup } from './proxy';
import {
  clockOf,
  collectReach,
  isFakeIp,
  leafNode,
  limitActive,
  matchesHost,
  normalizeReachHost,
  targetsOf,
  type ReachDnsFacts,
} from './reach';

describe('normalizeReachHost', () => {
  it('takes the host out of what people paste', () => {
    expect(normalizeReachHost('www.Example.com')).toBe('www.example.com');
    expect(normalizeReachHost(' https://user:pw@www.example.com:8443/watch?v=1#t ')).toBe('www.example.com');
    expect(normalizeReachHost('example.com.')).toBe('example.com');
    expect(normalizeReachHost('_dmarc.example.com')).toBe('_dmarc.example.com');
  });

  it('refuses what is not a domain name', () => {
    for (const bad of ['', 'localhost', '192.0.2.1', 'bad host.com', '-a.example.com', '例子.com', `${'a'.repeat(64)}.com`]) {
      expect([bad, normalizeReachHost(bad)]).toEqual([bad, null]);
    }
  });
});

describe('small helpers', () => {
  it('matches a name and its subdomains only', () => {
    expect(matchesHost('www.example.com', 'example.com')).toBe(true);
    expect(matchesHost('EXAMPLE.com', 'example.com')).toBe(true);
    expect(matchesHost('notexample.com', 'example.com')).toBe(false);
  });

  it('knows the FakeIP range', () => {
    expect(isFakeIp('198.18.0.7')).toBe(true);
    expect(isFakeIp('198.19.255.1')).toBe(true);
    expect(isFakeIp('198.20.0.1')).toBe(false);
    expect(isFakeIp('fd00::1')).toBe(false);
  });

  it('reads the router’s local clock with UTC getters', () => {
    // 1_800_000_000 = Friday 2027-01-15 08:00 when read as UTC.
    expect(clockOf(1_800_000_000)).toEqual({ weekday: 5, minute: 480 });
    expect(clockOf(undefined)).toBeNull();
    expect(clockOf(0)).toBeNull();
  });

  it('tells when a speed limit applies', () => {
    const rule: LimitRule = {
      mac: 'AA:BB:CC:00:00:01',
      enabled: true,
      download: 4000,
      upload: 1000,
      weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      start: '19:00',
      stop: '22:00',
    };
    expect(limitActive(rule, { weekday: 1, minute: 20 * 60 })).toBe(true);
    expect(limitActive(rule, { weekday: 6, minute: 20 * 60 })).toBe(false);
    expect(limitActive(rule, { weekday: 1, minute: 18 * 60 })).toBe(false);
    expect(limitActive(rule, null)).toBe(false);
    expect(limitActive({ ...rule, enabled: false }, { weekday: 1, minute: 20 * 60 })).toBe(false);
    const allDay = { ...rule, weekdays: [], start: undefined, stop: undefined };
    expect(limitActive(allDay, null)).toBe(true);
    expect(limitActive({ ...allDay, download: 0, upload: 0 }, null)).toBe(false);
  });

  it('follows group choices to the node that carries the traffic', () => {
    const groups: ProxyGroup[] = [
      { name: 'Proxy', type: 'Selector', selectable: true, now: 'Auto', nodes: [{ id: 'Auto', name: 'Auto' }] },
      {
        name: 'Auto',
        type: 'URLTest',
        selectable: false,
        now: 'HK',
        nodes: [
          { id: 'HK', name: 'HK', delayMs: 41 },
          { id: 'JP', name: 'JP', delayMs: null },
        ],
      },
    ];
    expect(leafNode(groups)).toEqual({ node: 'HK', delayMs: 41 });
    const main: ProxyGroup[] = [
      { name: 'main', type: 'main', selectable: true, now: 'cfg1', nodes: [{ id: 'cfg1', name: 'JP-Osaka' }] },
    ];
    expect(leafNode(main)).toEqual({ node: 'JP-Osaka', delayMs: undefined });
    expect(leafNode([])).toEqual({});
  });

  it('looks for the addresses this device got, else the router’s', () => {
    const rec = (answers: string[]): DnsRecord => ({
      ts: 1,
      mac: 'AA:BB:CC:00:00:01',
      name: 'www.example.com',
      type: 'A',
      rcode: 'NOERROR',
      answers,
    });
    const dns: ReachDnsFacts = {
      logged: true,
      device: [rec(['198.51.100.7', '0.0.0.0']), rec(['198.51.100.7', '2001:db8::7'])],
      others: [],
      router: { answers: [{ name: 'www.example.com', address: '198.51.100.9' }] },
    };
    expect(targetsOf(dns)).toEqual(['198.51.100.7']);
    expect(targetsOf({ ...dns, device: [rec(['0.0.0.0'])] })).toEqual([]);
    expect(targetsOf({ ...dns, device: [] })).toEqual(['198.51.100.9']);
    expect(targetsOf({ ...dns, device: [], router: null })).toEqual([]);
  });
});

describe('collectReach', () => {
  it('refuses a bad domain before asking the router anything', async () => {
    const conn = new FixtureConnection('none');
    await expect(
      collectReach(conn, { mac: 'AA:BB:CC:00:00:01', host: 'not a host', agent: null, proxies: [] }),
    ).rejects.toThrow('target-invalid');
    expect(conn.calls).toHaveLength(0);
  });
});
```

（`collectReach` 走完整流程的测试放在 Task 7 的演示契约测试里：它要用到的十几个调用在演示路由器上都有真实的实现。）

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/services/reach.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，找不到模块 `./reach`。

- [ ] **Step 3: 实现**

`src/api/services/reach.ts`：

```ts
import type { NslookupResult, PingSummary } from '@/features/diagnostics/tools';
import { normalizeMac } from '@/utils/mac';
import { isIPv4, prefixContains } from '@/utils/net';
import { activeWindow, ALL_DAYS, type Weekday } from '@/utils/weekly';

import type { RouterConnection } from '../connection/types';
import { uci, type UciSection } from '../uci';
import { ActionError } from './action-error';
import type { AgentInfo } from './agent';
import { agentDnsLog, agentQuotas, type DnsRecord, type QuotaState, type QuotaUsage } from './agent-control';
import { getRules, WEEKDAYS, type LimitRule } from './agent-rules';
import { getClients, type Client } from './clients';
import { getConnections, getDeviceConntrack, type RawConntrack } from './conntrack';
import { httpProbe, runTool, type HttpProbe } from './diag';
import { parseMacFilters } from './macfilter';
import { getInterfaces, pickWan } from './network';
import { activePeriod, parseSchedules } from './parental';
import { PROXY_SERVICES, type ProxyConnection, type ProxyGroup, type ProxyPlugin } from './proxy';

/**
 * Site access check (design D): why can this device not open that site? Collects read-only facts from
 * near to far — the device itself, DNS, its connections, the proxy and the router's own access — for the
 * pure judgement in features/diagnostics/reach.ts. Nothing here changes the router.
 */

/** Domain names as the design accepts them (case-insensitive, at least two labels). */
export const REACH_HOST = /^[a-z0-9_][a-z0-9_-]{0,62}(\.[a-z0-9_][a-z0-9_-]{0,62})+$/i;
/** Answers ad filters give for a blocked name. */
export const BLOCKED_ANSWERS: readonly string[] = ['0.0.0.0', '::'];
/** How far back the plugin's DNS log is searched. */
export const DNS_WINDOW_SEC = 30 * 60;
const DNS_LIMIT = 50;
const MAX_TARGETS = 16;

/** The host of a typed name or a pasted link, lower case; null when it is no domain name. */
export function normalizeReachHost(input: string): string | null {
  let s = input.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#]/)[0];
  s = s.slice(s.lastIndexOf('@') + 1);
  s = s.replace(/:\d+$/, '').replace(/\.$/, '');
  if (s.length > 253 || !REACH_HOST.test(s)) return null;
  // A numeric last label is an IPv4 address, not a name.
  return /^\d+$/.test(s.slice(s.lastIndexOf('.') + 1)) ? null : s;
}

/** Clash / mihomo hand out FakeIP addresses from 198.18.0.0/15. */
export const isFakeIp = (ip: string) => prefixContains('198.18.0.0/15', ip);

export const matchesHost = (name: string, host: string) => {
  const n = name.toLowerCase();
  return n === host || n.endsWith(`.${host}`);
};

/** The router's local weekday (0 = Sunday) and minute of the day. */
export interface Clock {
  weekday: number;
  minute: number;
}

/** `system info`'s localtime is local seconds: read with UTC getters (as devices/schedule.tsx does). */
export function clockOf(localtime: number | undefined): Clock | null {
  if (!localtime) return null;
  const d = new Date(localtime * 1000);
  return { weekday: d.getUTCDay(), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** Whether the plugin applies this speed limit now; a timed rule with an unknown clock counts as off. */
export function limitActive(r: LimitRule, clock: Clock | null): boolean {
  if (!r.enabled || (!r.download && !r.upload)) return false;
  const days: Weekday[] = r.weekdays.length
    ? r.weekdays.map((d) => ((WEEKDAYS.indexOf(d) + 1) % 7) as Weekday)
    : [...ALL_DAYS];
  if (!r.start || !r.stop) return clock ? days.includes(clock.weekday as Weekday) : !r.weekdays.length;
  return !!clock && !!activeWindow([{ days, from: r.start, to: r.stop }], clock.weekday, clock.minute);
}

/** The node that carries the traffic: from the first selectable group, through groups chosen in groups. */
export function leafNode(groups: ProxyGroup[]): { node?: string; delayMs?: number | null } {
  let group = groups.find((g) => g.selectable) ?? groups[0];
  const seen = new Set<string>();
  while (group?.now && !seen.has(group.name)) {
    seen.add(group.name);
    const now = group.now;
    const next = groups.find((g) => g.name === now);
    if (!next) {
      const node = group.nodes.find((n) => n.id === now);
      return { node: node?.name ?? now, delayMs: node?.delayMs };
    }
    group = next;
  }
  return {};
}

// ---- facts ----

export interface ReachInput {
  mac: string;
  /** As typed or pasted; normalized here. */
  host: string;
  /** The plugin when it runs (getAgentStatus "ok"), else null. */
  agent: AgentInfo | null;
  /** Proxy plugins found on the router (detectedPlugins). */
  proxies: ProxyPlugin[];
  /** ms; tests pin it. */
  now?: () => number;
}

export interface ReachDeviceFacts {
  online: boolean;
  /** RouteLink's "Block Internet" firewall rule. */
  paused: boolean;
  /** SSIDs whose MAC filter keeps it out (gateway only; empty for wired devices). */
  macFiltered: string[];
  /** The parental-control period blocking now, or null. */
  parental: { from: string; to: string } | null;
  quota?: { state: QuotaState; action: 'block' | 'limit'; pct: number };
  /** kbit/s of the speed limit applying now, 0 = no limit. */
  limit?: { download: number; upload: number };
}

export interface ReachDnsFacts {
  /** The plugin's DNS log was searched (plugin with DNS logging on). */
  logged: boolean;
  /** This device's lookups of the name (or its subdomains) in the window, newest first. */
  device: DnsRecord[];
  /** Other devices' lookups; only searched when this device has none. */
  others: DnsRecord[];
  /** nslookup on the router; null when it could not run. */
  router: NslookupResult | null;
}

export interface ReachConn {
  protocol: string;
  dst: string;
  dport?: number;
  state?: string;
  /** Something came back; undefined when the table cannot tell (LuCI's list). */
  replied?: boolean;
  /** Both directions. */
  bytes?: number;
  replyBytes?: number;
}

export interface ReachConnFacts {
  /** IPv4 addresses step 2 resolved: what the connections are matched against. */
  targets: string[];
  /** 'raw': nf_conntrack (replies known); 'luci': getConntrackList (totals only); null: not read. */
  source: 'raw' | 'luci' | null;
  list: ReachConn[];
}

export interface ReachProxyFacts {
  plugin: ProxyPlugin;
  /** undefined when the process list cannot be read. */
  running?: boolean;
  node?: string;
  /** Last measured delay of the node; null: it timed out. */
  delayMs?: number | null;
  operationMode?: string;
  /** OpenClash: the core's connections to the host (all devices). */
  matches: ProxyConnection[];
}

export interface ReachEgressFacts {
  /** undefined when no WAN interface was found (an access point, or an unreadable list). */
  wanUp?: boolean;
  ping: PingSummary | null;
  http: HttpProbe;
}

export interface ReachFacts {
  host: string;
  mac: string;
  deviceName: string;
  deviceIp?: string;
  /** Names of the other devices in the DNS evidence, by MAC. */
  names: Record<string, string>;
  device: ReachDeviceFacts;
  dns: ReachDnsFacts;
  connections: ReachConnFacts;
  /** Only the plugins switched on. */
  proxies: ReachProxyFacts[];
  egress: ReachEgressFacts;
}

const macOf = (mac: string) => normalizeMac(mac) ?? mac.toUpperCase();
const NO_CONFIG: Record<string, UciSection> = {};

async function deviceFacts(conn: RouterConnection, client: Client, agent: AgentInfo | null): Promise<ReachDeviceFacts> {
  const on = (module: string) => !!agent?.modules.includes(module);
  const [wireless, firewall, clock, quotas, limits] = await Promise.all([
    client.connection === 'wired' ? NO_CONFIG : uci.get(conn, 'wireless').catch(() => NO_CONFIG),
    uci.get(conn, 'firewall').catch(() => NO_CONFIG),
    conn
      .call<{ localtime?: number }>('system', 'info')
      .then((i) => clockOf(i.localtime))
      .catch(() => null),
    on('quotas') ? agentQuotas(conn).catch((): QuotaUsage[] => []) : ([] as QuotaUsage[]),
    on('limits')
      ? getRules(conn)
          .then((r) => r.limits)
          .catch((): LimitRule[] => [])
      : ([] as LimitRule[]),
  ]);
  const mac = macOf(client.mac);
  const schedule = parseSchedules(firewall).get(mac);
  const period = schedule?.enabled && clock ? activePeriod(schedule.periods, clock.weekday, clock.minute) : null;
  const quota = quotas.find((q) => q.mac === mac);
  const limit = limits.find((l) => l.mac === mac && limitActive(l, clock));
  return {
    online: client.online,
    paused: client.isBlocked,
    macFiltered: parseMacFilters(wireless)
      .filter((f) => (f.mode === 'deny' ? f.macs.includes(mac) : f.mode === 'allow' && !f.macs.includes(mac)))
      .map((f) => f.ssid),
    parental: period ? { from: period.from, to: period.to } : null,
    ...(quota ? { quota: { state: quota.state, action: quota.action, pct: quota.pct } } : {}),
    ...(limit ? { limit: { download: limit.download, upload: limit.upload } } : {}),
  };
}

async function dnsFacts(
  conn: RouterConnection,
  mac: string,
  host: string,
  agent: AgentInfo | null,
  nowSec: number,
): Promise<ReachDnsFacts> {
  const logged = !!agent && agent.capabilities.includes('dns') && agent.dnsEnabled;
  const lookup = runTool(conn, 'nslookup', host)
    .then((r) => (r.tool === 'nslookup' ? r.summary : null))
    .catch(() => null);
  const range = { start: nowSec - DNS_WINDOW_SEC, end: nowSec + 1, q: host, limit: DNS_LIMIT };
  const search = (q: Parameters<typeof agentDnsLog>[1]) =>
    agentDnsLog(conn, q)
      .then((r) => r.records.filter((x) => matchesHost(x.name, host)))
      .catch((): DnsRecord[] => []);
  const device = logged ? await search({ ...range, mac }) : [];
  const others = logged && !device.length ? (await search(range)).filter((r) => r.mac !== mac) : [];
  return { logged, device, others, router: await lookup };
}

/** What the device would connect to: its own answers when it looked the name up, else the router's. */
export function targetsOf(dns: ReachDnsFacts): string[] {
  const answers = dns.device.length
    ? dns.device.flatMap((r) => r.answers)
    : (dns.router?.answers ?? []).flatMap((a) => (a.address ? [a.address] : []));
  return [...new Set(answers.filter((a) => isIPv4(a) && !BLOCKED_ANSWERS.includes(a)))].slice(0, MAX_TARGETS);
}

const toReachConn = (c: RawConntrack): ReachConn => ({
  protocol: c.protocol,
  dst: c.dst,
  dport: c.dport,
  state: c.state,
  replied: !c.unreplied && (c.replyBytes === undefined || c.replyBytes > 0),
  bytes: c.origBytes === undefined && c.replyBytes === undefined ? undefined : (c.origBytes ?? 0) + (c.replyBytes ?? 0),
  replyBytes: c.replyBytes,
});

async function connectionFacts(conn: RouterConnection, ip: string | undefined, targets: string[]): Promise<ReachConnFacts> {
  const facts: ReachConnFacts = { targets, source: null, list: [] };
  if (!ip || !targets.length) return facts;
  const wanted = (src: string, dst: string) => src === ip && targets.includes(dst);
  const raw = await getDeviceConntrack(conn, ip);
  if (raw) return { ...facts, source: 'raw', list: raw.filter((c) => wanted(c.src, c.dst)).map(toReachConn) };
  const luci = await getConnections(conn).catch(() => null);
  if (!luci) return facts;
  return {
    ...facts,
    source: 'luci',
    list: luci
      .filter((c) => wanted(c.src, c.dst))
      .map((c) => ({ protocol: c.protocol, dst: c.dst, dport: c.dport, bytes: c.bytes })),
  };
}

async function proxyFacts(conn: RouterConnection, host: string, plugins: ProxyPlugin[]): Promise<ReachProxyFacts[]> {
  const all = await Promise.all(
    plugins.map(async (plugin): Promise<ReachProxyFacts | null> => {
      const service = PROXY_SERVICES[plugin];
      const status = await service.getStatus(conn).catch(() => null);
      if (!status?.enabled) return null;
      const up = status.running !== false;
      const [nodes, matches] = await Promise.all([
        up ? service.listNodes(conn).catch(() => null) : null,
        up && service.connectionsFor ? service.connectionsFor(conn, host).catch((): ProxyConnection[] => []) : [],
      ]);
      const leaf = nodes ? leafNode(nodes.groups) : {};
      return {
        plugin,
        running: status.running,
        node: leaf.node ?? status.node,
        delayMs: leaf.delayMs,
        operationMode: status.operationMode,
        matches,
      };
    }),
  );
  return all.filter((p): p is ReachProxyFacts => p !== null);
}

async function egressFacts(conn: RouterConnection, host: string): Promise<ReachEgressFacts> {
  const [wanUp, ping, http] = await Promise.all([
    getInterfaces(conn)
      .then((ifs) => {
        const w = pickWan(ifs);
        return w ? w.up && w.ipv4.length + w.ipv6.length > 0 : undefined;
      })
      .catch(() => undefined),
    runTool(conn, 'ping', host, { count: 3 })
      .then((r) => (r.tool === 'ping' ? r.summary : null))
      .catch(() => null),
    httpProbe(conn, host).catch((): HttpProbe => ({ ran: false })),
  ]);
  return { ...(wanUp === undefined ? {} : { wanUp }), ping, http };
}

/** Everything the five steps need; the connections step waits for the addresses DNS gave. */
export async function collectReach(conn: RouterConnection, input: ReachInput): Promise<ReachFacts> {
  const host = normalizeReachHost(input.host);
  if (!host) throw new ActionError('target-invalid');
  const mac = macOf(input.mac);
  const clients = await getClients(conn);
  const client = clients.find((c) => macOf(c.mac) === mac);
  if (!client) throw new ActionError('device-unknown');
  const nowSec = Math.floor((input.now ?? Date.now)() / 1000);
  const [device, dns, proxies, egress] = await Promise.all([
    deviceFacts(conn, client, input.agent),
    dnsFacts(conn, mac, host, input.agent, nowSec),
    proxyFacts(conn, host, input.proxies),
    egressFacts(conn, host),
  ]);
  const connections = await connectionFacts(conn, client.ipv4, targetsOf(dns));
  const names: Record<string, string> = {};
  for (const r of dns.others) names[r.mac] = clients.find((c) => macOf(c.mac) === r.mac)?.name ?? r.mac;
  return {
    host,
    mac,
    deviceName: client.name,
    deviceIp: client.ipv4,
    names,
    device,
    dns,
    connections,
    proxies,
    egress,
  };
}
```

- [ ] **Step 4: 运行，确认通过，并类型检查**

Run: `npx jest src/api/services/reach.test.ts --cacheDirectory E:/tmp/routelink-reach/jest && npm run typecheck`
Expected: PASS；`tsc` 没有错误。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/reach.ts src/api/services/reach.test.ts
git commit -m "feat(diag): collect the facts of a site access check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: 判断（`features/diagnostics/reach.ts`）

**Files:**
- Create: `src/features/diagnostics/reach.ts`
- Test: `src/features/diagnostics/reach.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `BLOCKED_ANSWERS`、`isFakeIp` 和全部 `Reach*Facts` 类型；Task 2 `HttpProbe`；Task 3 `ProxyConnection`
- Produces:
  - `type ReachStatus = 'ok' | 'warn' | 'bad' | 'none'`、`type ReachStepId = 'device' | 'dns' | 'connection' | 'proxy' | 'egress'`
  - `type ReachSummary`（下面代码里的联合类型，键名就是 i18n 的 `diagnostics:reach.summary.<键>`）
  - `type ReachEvidence`（按 `kind` 区分的联合类型）
  - `interface ReachStep { id: ReachStepId; status: ReachStatus; summary: ReachSummary; evidence: ReachEvidence[] }`
  - `interface ReachDiagnosis { level: 'ok' | 'warn' | 'bad'; conclusion?: ReachStep; steps: ReachStep[] }`
  - `SLOW_NODE_MS = 1000`、`answerVerdict`、`judgeDevice`、`judgeDns`、`judgeConnection`、`judgeProxy`、`judgeEgress`、`diagnoseReach(facts: ReachFacts): ReachDiagnosis`

- [ ] **Step 1: 写失败的测试**

`src/features/diagnostics/reach.test.ts`：

```ts
import type { DnsRecord } from '@/api/services/agent-control';
import type { ReachFacts, ReachProxyFacts } from '@/api/services/reach';

import { diagnoseReach, judgeDns, judgeEgress, judgeProxy, type ReachStatus } from './reach';
import type { PingSummary } from './tools';

const MAC = 'AA:BB:CC:00:00:01';
const rec = (o: Partial<DnsRecord> = {}): DnsRecord => ({
  ts: 1_800_000_000,
  mac: MAC,
  name: 'www.example.com',
  type: 'A',
  rcode: 'NOERROR',
  answers: ['198.51.100.7'],
  ...o,
});
const ping = (received: number): PingSummary => ({
  transmitted: 3,
  received,
  lossPct: ((3 - received) / 3) * 100,
  avg: received ? 12 : undefined,
  replies: [],
});

function healthy(): ReachFacts {
  return {
    host: 'www.example.com',
    mac: MAC,
    deviceName: 'Laptop',
    deviceIp: '192.168.1.20',
    names: {},
    device: { online: true, paused: false, macFiltered: [], parental: null },
    dns: {
      logged: true,
      device: [rec()],
      others: [],
      router: { answers: [{ name: 'www.example.com', address: '198.51.100.7' }] },
    },
    connections: {
      targets: ['198.51.100.7'],
      source: 'raw',
      list: [{ protocol: 'tcp', dst: '198.51.100.7', dport: 443, state: 'ESTABLISHED', replied: true, replyBytes: 7000 }],
    },
    proxies: [],
    egress: { wanUp: true, ping: ping(3), http: { ran: true, tool: 'curl', ok: true, status: 200, ms: 180 } },
  };
}
const statuses = (f: ReachFacts) => diagnoseReach(f).steps.map((s) => [s.id, s.status, s.summary]);
const stepOf = (f: ReachFacts, id: string) => diagnoseReach(f).steps.find((s) => s.id === id)!;

describe('diagnoseReach', () => {
  it('passes a healthy device, without a proxy step when no proxy is on', () => {
    const d = diagnoseReach(healthy());
    expect(d.level).toBe('ok');
    expect(d.conclusion).toBeUndefined();
    expect(statuses(healthy())).toEqual([
      ['device', 'ok', 'deviceOk'],
      ['dns', 'ok', 'resolved'],
      ['connection', 'ok', 'replied'],
      ['egress', 'ok', 'httpOk'],
    ]);
  });

  it('concludes with the first problem, else the first warning', () => {
    const f = healthy();
    f.device.limit = { download: 4000, upload: 1000 };
    f.dns.device = [rec({ answers: ['0.0.0.0'] })];
    const d = diagnoseReach(f);
    expect([d.level, d.conclusion?.id, d.conclusion?.summary]).toEqual(['bad', 'dns', 'dnsBlocked']);
    const w = healthy();
    w.device.limit = { download: 4000, upload: 1000 };
    expect([diagnoseReach(w).level, diagnoseReach(w).conclusion?.summary]).toEqual(['warn', 'limited']);
  });
});

describe('device step', () => {
  const device = (o: Partial<ReachFacts['device']>) => {
    const f = healthy();
    f.device = { ...f.device, ...o };
    const s = stepOf(f, 'device');
    return [s.status, s.summary];
  };

  it('blocks before it judges being offline', () => {
    expect(device({ paused: true, online: false })).toEqual(['bad', 'paused']);
    expect(device({ parental: { from: '21:00', to: '07:00' } })).toEqual(['bad', 'parental']);
    expect(device({ quota: { state: 'exceeded', action: 'block', pct: 100 } })).toEqual(['bad', 'quotaBlocked']);
    expect(device({ online: false, macFiltered: ['Home'] })).toEqual(['bad', 'macFiltered']);
    expect(device({ online: false })).toEqual(['bad', 'offline']);
  });

  it('warns about slowing down, and keeps a filter of another network as evidence only', () => {
    expect(device({ quota: { state: 'exceeded', action: 'limit', pct: 104 } })).toEqual(['warn', 'quotaLimited']);
    expect(device({ quota: { state: 'warned', action: 'block', pct: 85 } })).toEqual(['ok', 'deviceOk']);
    const f = healthy();
    f.device.macFiltered = ['Guest'];
    expect(stepOf(f, 'device')).toMatchObject({
      status: 'ok',
      evidence: [{ kind: 'online', online: true }, { kind: 'macFilter', ssids: ['Guest'] }],
    });
  });
});

describe('DNS step', () => {
  const dns = (o: Partial<ReachFacts['dns']>, proxyUp = false) => {
    const s = judgeDns({ ...healthy().dns, ...o }, proxyUp);
    return [s.status, s.summary];
  };

  it('lets the newest answer that says something decide', () => {
    expect(dns({ device: [rec({ answers: ['0.0.0.0'] }), rec()] })).toEqual(['bad', 'dnsBlocked']);
    expect(dns({ device: [rec({ type: 'AAAA', answers: [] }), rec({ answers: ['::'] })] })).toEqual([
      'bad',
      'dnsBlocked',
    ]);
    expect(dns({ device: [rec({ rcode: 'NXDOMAIN', answers: [] })] })).toEqual(['bad', 'nxdomain']);
    expect(dns({ device: [rec({ rcode: 'SERVFAIL', answers: [] })] })).toEqual(['bad', 'dnsError']);
    expect(dns({ device: [rec({ type: 'AAAA', answers: [] })] })).toEqual(['warn', 'noAddress']);
  });

  it('accepts FakeIP answers only while a proxy runs', () => {
    expect(dns({ device: [rec({ answers: ['198.18.0.12'] })] }, true)).toEqual(['ok', 'fakeIp']);
    expect(dns({ device: [rec({ answers: ['198.18.0.12'] })] }, false)).toEqual(['warn', 'fakeIpNoProxy']);
  });

  it('only shows other devices’ lookups, without concluding from them', () => {
    const s = judgeDns({ ...healthy().dns, device: [], others: [rec({ mac: 'AA:BB:CC:00:00:02', answers: ['0.0.0.0'] })] }, false);
    expect([s.status, s.summary]).toEqual(['none', 'noDeviceLookup']);
    expect(s.evidence[0]).toMatchObject({ kind: 'record', own: false });
  });

  it('falls back to the router’s own lookup', () => {
    expect(dns({ device: [], logged: false })).toEqual(['ok', 'routerResolved']);
    expect(judgeDns({ ...healthy().dns, device: [], logged: false }, false).evidence[0]).toEqual({ kind: 'needsDnsLog' });
    expect(judgeDns({ ...healthy().dns, device: [] }, false).evidence[0]).toEqual({ kind: 'noLookup' });
    expect(dns({ device: [], router: { answers: [], error: 'NXDOMAIN' } })).toEqual(['bad', 'routerFailed']);
    expect(dns({ device: [], router: { answers: [{ name: 'www.example.com', address: '0.0.0.0' }] } })).toEqual([
      'bad',
      'routerBlocked',
    ]);
    expect(dns({ device: [], router: null })).toEqual(['none', 'dnsNotChecked']);
  });
});

describe('connection step', () => {
  const connection = (o: Partial<ReachFacts['connections']>) => {
    const f = healthy();
    f.connections = { ...f.connections, ...o };
    const s = stepOf(f, 'connection');
    return [s.status, s.summary];
  };

  it('needs addresses and a readable table', () => {
    expect(connection({ targets: [] })).toEqual(['none', 'noTarget']);
    expect(connection({ source: null })).toEqual(['none', 'connNotChecked']);
    expect(connection({ list: [] })).toEqual(['none', 'noConnection']);
    expect(connection({ source: 'luci', list: [{ protocol: 'tcp', dst: '198.51.100.7', bytes: 300 }] })).toEqual([
      'none',
      'repliesUnknown',
    ]);
  });

  it('blames the far end when nothing comes back', () => {
    expect(connection({ list: [{ protocol: 'tcp', dst: '198.51.100.7', dport: 443, replied: false }] })).toEqual([
      'bad',
      'noReply',
    ]);
  });
});

describe('proxy step', () => {
  const proxy = (o: Partial<ReachProxyFacts>, ip = '192.168.1.20'): [ReachStatus, string] | null => {
    const s = judgeProxy([{ plugin: 'openclash', running: true, node: 'HK 01', delayMs: 40, matches: [], ...o }], ip);
    return s ? [s.status, s.summary] : null;
  };
  const conn = (chains: string[], sourceIp = '192.168.1.20') => ({
    host: 'www.example.com',
    sourceIp,
    chains,
    upload: 0,
    download: 0,
  });

  it('is left out without a proxy that is on', () => {
    expect(judgeProxy([], '192.168.1.20')).toBeNull();
  });

  it('checks the process, the rules and the node', () => {
    expect(proxy({})).toEqual(['ok', 'proxyOk']);
    expect(proxy({ running: false })).toEqual(['bad', 'proxyDown']);
    expect(proxy({ matches: [conn(['REJECT'])] })).toEqual(['bad', 'proxyRejected']);
    expect(proxy({ matches: [conn(['REJECT'], '192.168.1.99')] })).toEqual(['ok', 'proxyOk']);
    expect(proxy({ delayMs: null })).toEqual(['bad', 'nodeTimeout']);
    expect(proxy({ delayMs: 1500 })).toEqual(['warn', 'nodeSlow']);
    // Going direct, the node does not matter.
    expect(proxy({ delayMs: null, matches: [conn(['DIRECT'])] })).toEqual(['ok', 'proxyOk']);
  });
});

describe('egress step', () => {
  const egress = (o: Partial<ReachFacts['egress']>) => {
    const s = judgeEgress({ ...healthy().egress, ...o });
    return [s.status, s.summary];
  };

  it('trusts HTTPS over ping', () => {
    expect(egress({ wanUp: false })).toEqual(['bad', 'wanDown']);
    expect(egress({ ping: ping(0) })).toEqual(['ok', 'httpOk']);
    const failed = { ran: true as const, tool: 'curl' as const, ok: false, error: 'timeout' as const, ms: 8000 };
    expect(egress({ http: failed })).toEqual(['warn', 'httpFailedPingOk']);
    expect(egress({ http: failed, ping: ping(0) })).toEqual(['bad', 'unreachable']);
  });

  it('uses ping when HTTPS could not be checked', () => {
    expect(egress({ http: { ran: false } })).toEqual(['ok', 'pingOk']);
    expect(egress({ http: { ran: false }, ping: ping(0) })).toEqual(['warn', 'pingFailed']);
    expect(egress({ http: { ran: false }, ping: null })).toEqual(['none', 'egressNotChecked']);
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/features/diagnostics/reach.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，找不到模块 `./reach`。

- [ ] **Step 3: 实现**

`src/features/diagnostics/reach.ts`：

```ts
import type { DnsRecord, QuotaState } from '@/api/services/agent-control';
import type { HttpProbe } from '@/api/services/diag';
import type { ProxyConnection } from '@/api/services/proxy';
import {
  BLOCKED_ANSWERS,
  isFakeIp,
  type ReachConn,
  type ReachConnFacts,
  type ReachDeviceFacts,
  type ReachDnsFacts,
  type ReachEgressFacts,
  type ReachFacts,
  type ReachProxyFacts,
} from '@/api/services/reach';

import type { NslookupResult, PingSummary } from './tools';

/**
 * Site access check (design D): the facts of services/reach.ts judged step by step, near to far. Pure,
 * so every rule is tested; the texts come from reach-present.ts. Summaries are fixed keys, the numbers
 * live in the evidence.
 */

export type ReachStatus = 'ok' | 'warn' | 'bad' | 'none';
export type ReachStepId = 'device' | 'dns' | 'connection' | 'proxy' | 'egress';

export type ReachSummary =
  // device
  | 'paused'
  | 'parental'
  | 'quotaBlocked'
  | 'macFiltered'
  | 'offline'
  | 'quotaLimited'
  | 'limited'
  | 'deviceOk'
  // dns
  | 'dnsBlocked'
  | 'nxdomain'
  | 'dnsError'
  | 'noAddress'
  | 'fakeIp'
  | 'fakeIpNoProxy'
  | 'resolved'
  | 'noDeviceLookup'
  | 'routerBlocked'
  | 'routerFailed'
  | 'routerResolved'
  | 'dnsNotChecked'
  // connection
  | 'noTarget'
  | 'connNotChecked'
  | 'noConnection'
  | 'repliesUnknown'
  | 'replied'
  | 'noReply'
  // proxy
  | 'proxyDown'
  | 'proxyRejected'
  | 'nodeTimeout'
  | 'nodeSlow'
  | 'proxyOk'
  // egress
  | 'wanDown'
  | 'httpOk'
  | 'httpFailedPingOk'
  | 'unreachable'
  | 'pingOk'
  | 'pingFailed'
  | 'egressNotChecked';

export type ReachEvidence =
  | { kind: 'online'; online: boolean }
  | { kind: 'paused' }
  | { kind: 'parental'; from: string; to: string }
  | { kind: 'macFilter'; ssids: string[] }
  | { kind: 'quota'; state: QuotaState; pct: number }
  | { kind: 'limit'; download: number; upload: number }
  | { kind: 'record'; record: DnsRecord; own: boolean }
  | { kind: 'noLookup' }
  | { kind: 'router'; result: NslookupResult }
  | { kind: 'routerNotRun' }
  | { kind: 'needsDnsLog' }
  | { kind: 'targets'; ips: string[] }
  | { kind: 'conn'; conn: ReachConn }
  | { kind: 'proxy'; proxy: ReachProxyFacts }
  | { kind: 'proxyConn'; conn: ProxyConnection }
  | { kind: 'wan'; up: boolean }
  | { kind: 'ping'; summary: PingSummary }
  | { kind: 'pingNotRun' }
  | { kind: 'http'; probe: Extract<HttpProbe, { ran: true }> }
  | { kind: 'httpNotRun' };

export interface ReachStep {
  id: ReachStepId;
  status: ReachStatus;
  summary: ReachSummary;
  evidence: ReachEvidence[];
}

export interface ReachDiagnosis {
  level: 'ok' | 'warn' | 'bad';
  /** The first step with a problem, else the first with a warning. */
  conclusion?: ReachStep;
  steps: ReachStep[];
}

/** A proxy node slower than this (its last measured delay) is worth a look. */
export const SLOW_NODE_MS = 1000;

type Verdict = [ReachStatus, ReachSummary];
const blocked = (a: string) => BLOCKED_ANSWERS.includes(a);
const make = (id: ReachStepId, [status, summary]: Verdict, evidence: ReachEvidence[]): ReachStep => ({
  id,
  status,
  summary,
  evidence,
});

function deviceVerdict(f: ReachDeviceFacts): Verdict {
  const exceeded = f.quota?.state === 'exceeded';
  if (f.paused) return ['bad', 'paused'];
  if (f.parental) return ['bad', 'parental'];
  if (exceeded && f.quota?.action === 'block') return ['bad', 'quotaBlocked'];
  // An online device evidently got past the MAC filters; offline, a filter explains it.
  if (!f.online) return ['bad', f.macFiltered.length ? 'macFiltered' : 'offline'];
  if (exceeded) return ['warn', 'quotaLimited'];
  if (f.limit) return ['warn', 'limited'];
  return ['ok', 'deviceOk'];
}

export function judgeDevice(f: ReachDeviceFacts): ReachStep {
  const evidence: ReachEvidence[] = [{ kind: 'online', online: f.online }];
  if (f.paused) evidence.push({ kind: 'paused' });
  if (f.parental) evidence.push({ kind: 'parental', from: f.parental.from, to: f.parental.to });
  if (f.macFiltered.length) evidence.push({ kind: 'macFilter', ssids: f.macFiltered });
  if (f.quota) evidence.push({ kind: 'quota', state: f.quota.state, pct: f.quota.pct });
  if (f.limit) evidence.push({ kind: 'limit', download: f.limit.download, upload: f.limit.upload });
  return make('device', deviceVerdict(f), evidence);
}

/** What one answer says; null when it says nothing (NOERROR without addresses: AAAA of an IPv4-only site). */
export function answerVerdict(rcode: string, answers: string[], proxyUp: boolean): Verdict | null {
  if (rcode === 'NXDOMAIN') return ['bad', 'nxdomain'];
  if (rcode !== 'NOERROR') return ['bad', 'dnsError'];
  if (!answers.length) return null;
  if (answers.every(blocked)) return ['bad', 'dnsBlocked'];
  if (answers.some(isFakeIp)) return proxyUp ? ['ok', 'fakeIp'] : ['warn', 'fakeIpNoProxy'];
  return ['ok', 'resolved'];
}

function routerVerdict(r: NslookupResult): Verdict {
  const addresses = r.answers.flatMap((a) => (a.address ? [a.address] : []));
  if (!addresses.length) return ['bad', 'routerFailed'];
  if (addresses.every(blocked)) return ['bad', 'routerBlocked'];
  return ['ok', 'routerResolved'];
}

export function judgeDns(f: ReachDnsFacts, proxyUp: boolean): ReachStep {
  const router: ReachEvidence[] = f.router ? [{ kind: 'router', result: f.router }] : [{ kind: 'routerNotRun' }];
  if (f.device.length) {
    // Newest first: the latest answer that says something decides.
    const verdict = f.device.map((r) => answerVerdict(r.rcode, r.answers, proxyUp)).find((v) => v !== null);
    const own = f.device.slice(0, 4).map((record): ReachEvidence => ({ kind: 'record', record, own: true }));
    return make('dns', verdict ?? ['warn', 'noAddress'], [...own, ...router]);
  }
  const evidence: ReachEvidence[] = f.logged ? [] : [{ kind: 'needsDnsLog' }];
  if (f.others.length) {
    // Other devices' answers are evidence only: this device may use another resolver.
    const others = f.others.slice(0, 3).map((record): ReachEvidence => ({ kind: 'record', record, own: false }));
    return make('dns', ['none', 'noDeviceLookup'], [...evidence, ...others, ...router]);
  }
  if (f.logged) evidence.push({ kind: 'noLookup' });
  if (!f.router) return make('dns', ['none', 'dnsNotChecked'], [...evidence, ...router]);
  return make('dns', routerVerdict(f.router), [...evidence, ...router]);
}

export function judgeConnection(f: ReachConnFacts): ReachStep {
  const evidence: ReachEvidence[] = f.targets.length ? [{ kind: 'targets', ips: f.targets }] : [];
  if (!f.targets.length) return make('connection', ['none', 'noTarget'], evidence);
  if (!f.source) return make('connection', ['none', 'connNotChecked'], evidence);
  evidence.push(...f.list.slice(0, 5).map((conn): ReachEvidence => ({ kind: 'conn', conn })));
  if (!f.list.length) return make('connection', ['none', 'noConnection'], evidence);
  if (f.source === 'luci') return make('connection', ['none', 'repliesUnknown'], evidence);
  return make('connection', f.list.some((c) => c.replied) ? ['ok', 'replied'] : ['bad', 'noReply'], evidence);
}

function proxyVerdict(list: ReachProxyFacts[], mine: ProxyConnection[]): Verdict {
  if (list.some((p) => p.running === false)) return ['bad', 'proxyDown'];
  if (mine.some((m) => /^REJECT/i.test(m.chains[0] ?? ''))) return ['bad', 'proxyRejected'];
  // Connections that go direct do not depend on the node.
  if (mine.length && mine.every((m) => m.chains[0] === 'DIRECT')) return ['ok', 'proxyOk'];
  if (list.some((p) => p.delayMs === null)) return ['bad', 'nodeTimeout'];
  if (list.some((p) => (p.delayMs ?? 0) > SLOW_NODE_MS)) return ['warn', 'nodeSlow'];
  return ['ok', 'proxyOk'];
}

/** Null without a proxy that is switched on: the step is left out (design D, step 4). */
export function judgeProxy(list: ReachProxyFacts[], deviceIp?: string): ReachStep | null {
  if (!list.length) return null;
  const mine = list.flatMap((p) => p.matches.filter((m) => !deviceIp || m.sourceIp === deviceIp));
  const evidence: ReachEvidence[] = [
    ...list.map((proxy): ReachEvidence => ({ kind: 'proxy', proxy })),
    ...mine.slice(0, 3).map((conn): ReachEvidence => ({ kind: 'proxyConn', conn })),
  ];
  return make('proxy', proxyVerdict(list, mine), evidence);
}

function egressVerdict(f: ReachEgressFacts): Verdict {
  if (f.wanUp === false) return ['bad', 'wanDown'];
  const pinged = !!f.ping && f.ping.received > 0;
  // Many sites drop ping: an HTTPS answer decides when there is one.
  if (f.http.ran) return f.http.ok ? ['ok', 'httpOk'] : pinged ? ['warn', 'httpFailedPingOk'] : ['bad', 'unreachable'];
  if (!f.ping) return ['none', 'egressNotChecked'];
  return pinged ? ['ok', 'pingOk'] : ['warn', 'pingFailed'];
}

export function judgeEgress(f: ReachEgressFacts): ReachStep {
  const evidence: ReachEvidence[] = [];
  if (f.wanUp !== undefined) evidence.push({ kind: 'wan', up: f.wanUp });
  evidence.push(f.ping ? { kind: 'ping', summary: f.ping } : { kind: 'pingNotRun' });
  evidence.push(f.http.ran ? { kind: 'http', probe: f.http } : { kind: 'httpNotRun' });
  return make('egress', egressVerdict(f), evidence);
}

export function diagnoseReach(f: ReachFacts): ReachDiagnosis {
  const proxyUp = f.proxies.some((p) => p.running !== false);
  const proxy = judgeProxy(f.proxies, f.deviceIp);
  const steps = [
    judgeDevice(f.device),
    judgeDns(f.dns, proxyUp),
    judgeConnection(f.connections),
    ...(proxy ? [proxy] : []),
    judgeEgress(f.egress),
  ];
  const conclusion = steps.find((s) => s.status === 'bad') ?? steps.find((s) => s.status === 'warn');
  return { level: conclusion ? (conclusion.status as 'warn' | 'bad') : 'ok', conclusion, steps };
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/features/diagnostics/reach.test.ts --cacheDirectory E:/tmp/routelink-reach/jest && npm run typecheck`
Expected: PASS；`tsc` 没有错误。

- [ ] **Step 5: 提交**

```bash
git add src/features/diagnostics/reach.ts src/features/diagnostics/reach.test.ts
git commit -m "feat(diag): judge a site access check step by step

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: 文案、依据和分享文本

**Files:**
- Create: `src/features/diagnostics/reach-present.ts`
- Modify: `src/i18n/locales/en/diagnostics.json`、`src/i18n/locales/zh-CN/diagnostics.json`（`entries` 加两个键；顶层加 `reach`）
- Modify: `src/i18n/locales/en/errors.json`、`src/i18n/locales/zh-CN/errors.json`（`action` 加 `device-unknown`）
- Test: `src/features/diagnostics/reach-present.test.ts`

**Interfaces:**
- Consumes: Task 5 的类型和 `diagnoseReach`；`MarkState`（`./StatusMark`）；`round1`（`./present`）；`formatClock`、`formatDayTime`（`@/utils/dates`）；`formatBytes`（`@/utils/format`）
- Produces:
  - `reachMark(status: ReachStatus): MarkState`
  - `reachSummaryText(t: AppT, step: ReachStep): string`
  - `reachEvidenceText(t: AppT, e: ReachEvidence, nameOf: (mac: string) => string): string`
  - `reachHeadline(t: AppT, d: ReachDiagnosis | undefined, running: boolean): { state: MarkState; title: string; detail?: string }`
  - `reachText(t: AppT, lang: AppLanguage, r: { router: string; at: number; facts: ReachFacts; diagnosis: ReachDiagnosis }): string`

- [ ] **Step 1: 写文案**

`src/i18n/locales/en/diagnostics.json`：在 `"entries"` 对象里 `"speed": "Speed test",` 之后加：

```json
    "reach": "Site access check",
    "reachHint": "When one device cannot open a site",
```

在文件最外层对象的最后（`"speed": { … }` 之后，加逗号）加：

```json
  "reach": {
    "title": "Site access check",
    "deviceRow": "Check access to a site…",
    "prompt": {
      "title": "Check access to a site",
      "hint": "A site this device cannot open, e.g. www.example.com. A pasted link works too.",
      "placeholder": "www.example.com",
      "invalid": "Enter a domain name such as www.example.com",
      "run": "Check"
    },
    "form": {
      "device": "Device",
      "chooseDevice": "Choose a device",
      "host": "Site",
      "run": "Check",
      "running": "Checking…",
      "needDevice": "Choose a device first"
    },
    "progress": "Checking the device, DNS, connections, proxy and the router's own access; about 15 seconds",
    "finished": "Finished {{time}}",
    "share": "Share the results",
    "failed": "The check could not finish: {{reason}}",
    "footer": "Only reads the router's state and logs; nothing is changed. To see this device's own DNS lookups, the RouteLink plugin needs DNS logging on.",
    "headline": {
      "idle": "No result yet",
      "running": "Checking…",
      "ok": "Nothing wrong found",
      "warn": "Worth a look: {{step}}",
      "bad": "The problem may be at: {{step}}"
    },
    "step": {
      "device": "Device",
      "dns": "DNS lookup",
      "connection": "Connections",
      "proxy": "Proxy",
      "egress": "Router's own access"
    },
    "status": { "ok": "OK", "warn": "Warning", "bad": "Problem", "none": "No data" },
    "summary": {
      "paused": "Internet is blocked for this device",
      "parental": "Parental control is blocking it right now",
      "quotaBlocked": "Its data quota is used up and it is cut off",
      "macFiltered": "The Wi-Fi MAC filter keeps it out",
      "offline": "The device is offline",
      "quotaLimited": "Its data quota is used up and it is slowed down",
      "limited": "A speed limit applies right now",
      "deviceOk": "Online and not blocked",
      "dnsBlocked": "The name is blocked (answered 0.0.0.0 or ::), usually by an ad filter",
      "nxdomain": "The name does not exist (NXDOMAIN)",
      "dnsError": "The DNS server answered with an error",
      "noAddress": "Looked up, but no address came back",
      "fakeIp": "Got a proxy FakeIP address; the proxy takes it from here",
      "fakeIpNoProxy": "Got a FakeIP address, but no proxy is running",
      "resolved": "This device's lookups resolve",
      "noDeviceLookup": "This device has not looked the name up in the last 30 minutes",
      "routerBlocked": "The name is blocked when the router looks it up",
      "routerFailed": "The router cannot resolve the name itself",
      "routerResolved": "The router resolves the name itself",
      "dnsNotChecked": "DNS could not be checked",
      "noTarget": "No address to look for",
      "connNotChecked": "The connection table could not be read",
      "noConnection": "No connections to the site; the device may not have tried yet",
      "repliesUnknown": "There are connections to the site, but whether it answers cannot be told",
      "replied": "Connected, and the site answers",
      "noReply": "Connections go out, but the site does not answer",
      "proxyDown": "The proxy is switched on but not running",
      "proxyRejected": "A proxy rule rejects the site",
      "nodeTimeout": "The proxy node times out",
      "nodeSlow": "The proxy node is slow",
      "proxyOk": "The proxy is fine",
      "wanDown": "The router's WAN is down",
      "httpOk": "The router itself can open the site",
      "httpFailedPingOk": "The router can ping the site but HTTPS does not answer",
      "unreachable": "The router itself cannot reach the site",
      "pingOk": "The router can ping the site (HTTPS not checked)",
      "pingFailed": "The router cannot ping the site (many sites ignore ping)",
      "egressNotChecked": "Could not check from the router"
    },
    "evidence": {
      "online": "The device is online",
      "offline": "The device is offline right now",
      "paused": "“Block Internet” is on for it in RouteLink",
      "parental": "Parental control period {{window}} is in effect",
      "macFilter": "Kept out by the MAC filter of: {{ssids}}",
      "quota": "Data quota {{pct}}% used, {{state}}",
      "limit": "Speed limit now: down {{down}}, up {{up}}",
      "unlimited": "no limit",
      "recordOwn": "{{time}} looked up {{name}} ({{type}}): {{result}}",
      "recordOther": "{{time}} {{device}} looked up {{name}} ({{type}}): {{result}}",
      "noAnswer": "no address",
      "noLookup": "No device looked the name up in the last 30 minutes",
      "router": "Router's own lookup: {{result}}",
      "routerNotRun": "nslookup could not run on the router",
      "needsDnsLog": "With the RouteLink plugin and DNS logging on, this device's own lookups show here",
      "targets": "Looking for connections to {{ips}}",
      "connReplied": "{{proto}} {{dst}}, answered ({{bytes}})",
      "connAnswered": "{{proto}} {{dst}}, answered",
      "connNoReply": "{{proto}} {{dst}}, no answer",
      "connTotal": "{{proto}} {{dst}}, {{bytes}} in all",
      "proxyRunning": "{{plugin}} is running",
      "proxyStopped": "{{plugin}} is on but not running",
      "proxyNode": "node {{node}}",
      "proxyDelay": "{{ms}} ms",
      "proxyNodeTimeout": "delay test timed out",
      "proxyConn": "{{host}} → {{chain}} (rule {{rule}})",
      "wanUp": "WAN is up",
      "wanDown": "WAN is down",
      "ping": "Router ping: {{received}} of {{sent}} answered, {{ms}} ms average",
      "pingLost": "Router ping: none of {{sent}} answered",
      "pingError": "Router ping failed: {{error}}",
      "pingNotRun": "ping could not run on the router",
      "httpOk": "Router HTTPS request: HTTP {{status}} in {{ms}} ms",
      "httpAnswered": "Router HTTPS request: answered in {{ms}} ms",
      "httpFailed": "Router HTTPS request failed: {{error}}",
      "httpNotRun": "The router has neither curl nor uclient-fetch, so HTTPS was not checked"
    },
    "quotaState": {
      "ok": "within the quota",
      "warned": "over 80%",
      "exceeded": "used up",
      "allowed": "allowed for now"
    },
    "httpError": {
      "resolve": "the name does not resolve",
      "connect": "cannot connect",
      "timeout": "timed out",
      "tls": "TLS handshake failed",
      "other": "{{detail}}"
    },
    "shareText": {
      "title": "RouteLink site access check · {{device}} → {{host}} · {{router}} · {{time}}",
      "status": { "ok": "[OK]", "warn": "[Warning]", "bad": "[Problem]", "none": "[No data]" }
    }
  }
```

`src/i18n/locales/zh-CN/diagnostics.json`：`"entries"` 里 `"speed": "测速",` 之后加：

```json
    "reach": "访问诊断",
    "reachHint": "某台设备打不开某个网站时用",
```

最外层最后加（键和英文完全相同）：

```json
  "reach": {
    "title": "访问诊断",
    "deviceRow": "诊断访问…",
    "prompt": {
      "title": "诊断访问",
      "hint": "输入这台设备打不开的网站，比如 www.example.com，也可以直接粘贴网址",
      "placeholder": "www.example.com",
      "invalid": "请输入域名，比如 www.example.com",
      "run": "开始诊断"
    },
    "form": {
      "device": "设备",
      "chooseDevice": "选择设备",
      "host": "网站",
      "run": "开始诊断",
      "running": "正在诊断…",
      "needDevice": "请先选一台设备"
    },
    "progress": "正在检查设备、DNS、连接、代理和路由器出口，大约 15 秒",
    "finished": "{{time}} 完成",
    "share": "分享诊断结果",
    "failed": "诊断没能完成：{{reason}}",
    "footer": "只读取路由器上的状态和记录，不改任何设置。要看到这台设备自己的 DNS 查询，需要 RouteLink 插件并打开 DNS 记录。",
    "headline": {
      "idle": "还没有结果",
      "running": "正在诊断…",
      "ok": "没有发现问题",
      "warn": "需要留意：{{step}}",
      "bad": "问题可能在：{{step}}"
    },
    "step": {
      "device": "设备",
      "dns": "DNS 解析",
      "connection": "连接",
      "proxy": "代理",
      "egress": "路由器出口"
    },
    "status": { "ok": "正常", "warn": "留意", "bad": "有问题", "none": "无数据" },
    "summary": {
      "paused": "这台设备被禁止上网",
      "parental": "家长控制正在拦截它",
      "quotaBlocked": "流量配额已用完，已断网",
      "macFiltered": "被 Wi-Fi 的 MAC 过滤挡在外面",
      "offline": "设备不在线",
      "quotaLimited": "流量配额已用完，正在限速",
      "limited": "现在正在限速",
      "deviceOk": "设备在线，没有被拦截",
      "dnsBlocked": "域名被拦截（应答是 0.0.0.0 或 ::），通常是广告过滤",
      "nxdomain": "域名不存在（NXDOMAIN）",
      "dnsError": "DNS 服务器返回了错误",
      "noAddress": "查询了，但没有返回地址",
      "fakeIp": "拿到代理的 FakeIP 地址，由代理接手",
      "fakeIpNoProxy": "拿到的是 FakeIP 地址，但代理没有运行",
      "resolved": "这台设备解析正常",
      "noDeviceLookup": "最近 30 分钟这台设备没有查询过这个域名",
      "routerBlocked": "路由器自己解析时域名被拦截",
      "routerFailed": "路由器自己解析不了这个域名",
      "routerResolved": "路由器自己能解析这个域名",
      "dnsNotChecked": "没能检查 DNS",
      "noTarget": "没有可以核对的地址",
      "connNotChecked": "没能读取连接表",
      "noConnection": "没有发往这个网站的连接，设备可能还没有发起访问",
      "repliesUnknown": "有发往这个网站的连接，但看不出对方有没有回应",
      "replied": "有连接，对方有回应",
      "noReply": "发出了连接，但对方没有回应",
      "proxyDown": "代理已开启，但没有运行",
      "proxyRejected": "代理规则拒绝了这个网站",
      "nodeTimeout": "代理节点超时",
      "nodeSlow": "代理节点很慢",
      "proxyOk": "代理正常",
      "wanDown": "路由器的 WAN 不在线",
      "httpOk": "路由器自己能打开这个网站",
      "httpFailedPingOk": "路由器能 ping 通，但 HTTPS 没有回应",
      "unreachable": "路由器自己也访问不了这个网站",
      "pingOk": "路由器能 ping 通（没能检查 HTTPS）",
      "pingFailed": "路由器 ping 不通（很多网站不回应 ping）",
      "egressNotChecked": "没能在路由器上检查"
    },
    "evidence": {
      "online": "设备在线",
      "offline": "设备现在不在线",
      "paused": "已在 RouteLink 里对它“禁止上网”",
      "parental": "家长控制时段 {{window}} 正在生效",
      "macFilter": "这些 Wi-Fi 的 MAC 过滤不让它连接：{{ssids}}",
      "quota": "流量配额已用 {{pct}}%，{{state}}",
      "limit": "现在限速：下行 {{down}}，上行 {{up}}",
      "unlimited": "不限",
      "recordOwn": "{{time}} 查询 {{name}}（{{type}}）：{{result}}",
      "recordOther": "{{time}} {{device}} 查询 {{name}}（{{type}}）：{{result}}",
      "noAnswer": "没有地址",
      "noLookup": "最近 30 分钟没有设备查询过这个域名",
      "router": "路由器自己解析：{{result}}",
      "routerNotRun": "无法在路由器上运行 nslookup",
      "needsDnsLog": "装好 RouteLink 插件并打开 DNS 记录后，这里能看到这台设备自己的查询",
      "targets": "查找发往 {{ips}} 的连接",
      "connReplied": "{{proto}} {{dst}}，有回应（{{bytes}}）",
      "connAnswered": "{{proto}} {{dst}}，有回应",
      "connNoReply": "{{proto}} {{dst}}，没有回应",
      "connTotal": "{{proto}} {{dst}}，共 {{bytes}}",
      "proxyRunning": "{{plugin}} 正在运行",
      "proxyStopped": "{{plugin}} 已开启，但没有运行",
      "proxyNode": "节点 {{node}}",
      "proxyDelay": "{{ms}} ms",
      "proxyNodeTimeout": "测速超时",
      "proxyConn": "{{host}} → {{chain}}（规则 {{rule}}）",
      "wanUp": "WAN 在线",
      "wanDown": "WAN 不在线",
      "ping": "路由器 ping：{{sent}} 个收到 {{received}} 个，平均 {{ms}} ms",
      "pingLost": "路由器 ping：{{sent}} 个都没有回应",
      "pingError": "路由器 ping 失败：{{error}}",
      "pingNotRun": "无法在路由器上运行 ping",
      "httpOk": "路由器访问 HTTPS：HTTP {{status}}，用时 {{ms}} ms",
      "httpAnswered": "路由器访问 HTTPS：有回应，用时 {{ms}} ms",
      "httpFailed": "路由器访问 HTTPS 失败：{{error}}",
      "httpNotRun": "路由器上没有 curl 或 uclient-fetch，没能检查 HTTPS"
    },
    "quotaState": {
      "ok": "未超额",
      "warned": "已超过 80%",
      "exceeded": "已用完",
      "allowed": "临时放行中"
    },
    "httpError": {
      "resolve": "解析不了域名",
      "connect": "连不上服务器",
      "timeout": "超时",
      "tls": "TLS 握手失败",
      "other": "{{detail}}"
    },
    "shareText": {
      "title": "RouteLink 访问诊断 · {{device}} → {{host}} · {{router}} · {{time}}",
      "status": { "ok": "[正常]", "warn": "[留意]", "bad": "[有问题]", "none": "[无数据]" }
    }
  }
```

`errors.json`：两个语言的 `"action"` 对象里（例如 `"target-invalid"` 之后）各加一行：

- en：`"device-unknown": "This device is not in the device list",`
- zh-CN：`"device-unknown": "设备列表里没有这台设备",`

- [ ] **Step 2: 写失败的测试**

`src/features/diagnostics/reach-present.test.ts`：

```ts
import type { ReachFacts } from '@/api/services/reach';
import { i18n, initI18n, type AppT } from '@/i18n';
import { formatClock } from '@/utils/dates';

import { diagnoseReach, type ReachEvidence } from './reach';
import { reachEvidenceText, reachHeadline, reachMark, reachSummaryText, reachText } from './reach-present';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageCode: 'en' }] }));

beforeAll(() => {
  initI18n('en');
});
const T = ((...args: unknown[]) => (i18n.t as (...a: unknown[]) => string)(...args)) as unknown as AppT;
const TS = 1_800_000_000;

function blockedFacts(): ReachFacts {
  return {
    host: 'www.example.com',
    mac: 'AA:BB:CC:00:00:01',
    deviceName: 'Laptop',
    deviceIp: '192.168.1.20',
    names: { 'AA:BB:CC:00:00:02': 'Tablet' },
    device: { online: true, paused: false, macFiltered: [], parental: null },
    dns: {
      logged: true,
      device: [{ ts: TS, mac: 'AA:BB:CC:00:00:01', name: 'www.example.com', type: 'A', rcode: 'NOERROR', answers: ['0.0.0.0'] }],
      others: [],
      router: { answers: [{ name: 'www.example.com', address: '198.51.100.7' }] },
    },
    connections: { targets: [], source: null, list: [] },
    proxies: [],
    egress: { wanUp: true, ping: null, http: { ran: true, tool: 'curl', ok: true, status: 200, ms: 180 } },
  };
}

describe('reach texts', () => {
  it('maps the statuses onto the existing marks', () => {
    expect(['ok', 'warn', 'bad', 'none'].map((s) => reachMark(s as 'ok'))).toEqual(['ok', 'warn', 'fail', 'skip']);
  });

  it('heads with the step and its summary', () => {
    const d = diagnoseReach(blockedFacts());
    expect(reachHeadline(T, d, false)).toEqual({
      state: 'fail',
      title: 'The problem may be at: DNS lookup',
      detail: 'The name is blocked (answered 0.0.0.0 or ::), usually by an ad filter',
    });
    expect(reachHeadline(T, undefined, true)).toEqual({ state: 'running', title: 'Checking…' });
    expect(reachHeadline(T, undefined, false)).toEqual({ state: 'pending', title: 'No result yet' });
    expect(reachSummaryText(T, d.steps[0])).toBe('Online and not blocked');
  });

  it('writes the evidence', () => {
    const say = (e: ReachEvidence) => reachEvidenceText(T, e, (mac) => (mac === 'AA:BB:CC:00:00:02' ? 'Tablet' : mac));
    const record = blockedFacts().dns.device[0];
    expect(say({ kind: 'record', record, own: true })).toBe(`${formatClock(TS)} looked up www.example.com (A): 0.0.0.0`);
    expect(say({ kind: 'record', record: { ...record, mac: 'AA:BB:CC:00:00:02', rcode: 'NXDOMAIN', answers: [] }, own: false })).toBe(
      `${formatClock(TS)} Tablet looked up www.example.com (A): NXDOMAIN`,
    );
    expect(say({ kind: 'conn', conn: { protocol: 'tcp', dst: '198.51.100.7', dport: 443, replied: false } })).toBe(
      'TCP 198.51.100.7:443, no answer',
    );
    expect(say({ kind: 'limit', download: 4000, upload: 0 })).toBe('Speed limit now: down 4 Mbps, up no limit');
    expect(
      say({ kind: 'http', probe: { ran: true, tool: 'curl', ok: false, error: 'timeout', detail: 'curl exit 28', ms: 8000 } }),
    ).toBe('Router HTTPS request failed: timed out');
    expect(
      say({ kind: 'http', probe: { ran: true, tool: 'uclient-fetch', ok: false, error: 'other', detail: 'Failed to send request', ms: 90 } }),
    ).toBe('Router HTTPS request failed: Failed to send request');
    expect(
      say({ kind: 'proxy', proxy: { plugin: 'openclash', running: true, node: 'HK 01', delayMs: 38, matches: [] } }),
    ).toBe('OpenClash is running · node HK 01 · 38 ms');
    expect(
      say({
        kind: 'proxyConn',
        conn: { host: 'github.com', chains: ['HK 01', 'Auto', 'Proxy'], rule: 'DomainSuffix', rulePayload: 'github.com', upload: 0, download: 0 },
      }),
    ).toBe('github.com → Proxy → Auto → HK 01 (rule DomainSuffix github.com)');
  });

  it('shares in the one-click diagnosis layout', () => {
    const facts = blockedFacts();
    const text = reachText(T, 'en', { router: 'Home', at: TS, facts, diagnosis: diagnoseReach(facts) });
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^RouteLink site access check · Laptop → www\.example\.com · Home · /);
    expect(lines[1]).toBe(
      'The problem may be at: DNS lookup — The name is blocked (answered 0.0.0.0 or ::), usually by an ad filter',
    );
    expect(lines[2]).toBe('');
    expect(lines[3]).toBe('[OK] Device: Online and not blocked; The device is online');
    expect(lines[4]).toMatch(/^\[Problem\] DNS lookup: The name is blocked .*; Router's own lookup: 198\.51\.100\.7$/);
  });
});
```

- [ ] **Step 3: 运行，确认失败**

Run: `npx jest src/features/diagnostics/reach-present.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，找不到模块 `./reach-present`。

- [ ] **Step 4: 实现**

`src/features/diagnostics/reach-present.ts`：

```ts
import type { DnsRecord } from '@/api/services/agent-control';
import type { ReachFacts } from '@/api/services/reach';
import type { AppLanguage, AppT } from '@/i18n';
import { formatClock, formatDayTime } from '@/utils/dates';
import { formatBytes } from '@/utils/format';

import { round1 } from './present';
import type { ReachDiagnosis, ReachEvidence, ReachStatus, ReachStep } from './reach';
import type { MarkState } from './StatusMark';
import type { NslookupResult } from './tools';

/** How the site access check reads on screen and in the shared text. */

export const reachMark = (s: ReachStatus): MarkState => (s === 'bad' ? 'fail' : s === 'none' ? 'skip' : s);

export const reachSummaryText = (t: AppT, step: ReachStep) => t(`diagnostics:reach.summary.${step.summary}`);

/** kbit/s as the plugin stores limits; 0 is no limit. */
const rate = (t: AppT, kbit: number) =>
  kbit ? `${round1(kbit / 1000)} Mbps` : t('diagnostics:reach.evidence.unlimited');

function recordResult(t: AppT, r: DnsRecord): string {
  if (r.rcode !== 'NOERROR') return r.rcode;
  return r.answers.length ? r.answers.join(', ') : t('diagnostics:reach.evidence.noAnswer');
}

function lookupResult(t: AppT, r: NslookupResult): string {
  const addresses = r.answers.flatMap((a) => (a.address ? [a.address] : []));
  if (addresses.length) return addresses.join(', ');
  return r.error ?? t('diagnostics:reach.evidence.noAnswer');
}

export function reachEvidenceText(t: AppT, e: ReachEvidence, nameOf: (mac: string) => string): string {
  switch (e.kind) {
    case 'online':
      return t(e.online ? 'diagnostics:reach.evidence.online' : 'diagnostics:reach.evidence.offline');
    case 'paused':
      return t('diagnostics:reach.evidence.paused');
    case 'parental':
      return t('diagnostics:reach.evidence.parental', { window: `${e.from}–${e.to}` });
    case 'macFilter':
      return t('diagnostics:reach.evidence.macFilter', { ssids: e.ssids.join(', ') });
    case 'quota':
      return t('diagnostics:reach.evidence.quota', {
        pct: round1(e.pct),
        state: t(`diagnostics:reach.quotaState.${e.state}`),
      });
    case 'limit':
      return t('diagnostics:reach.evidence.limit', { down: rate(t, e.download), up: rate(t, e.upload) });
    case 'record': {
      const r = e.record;
      const values = { time: formatClock(r.ts), name: r.name, type: r.type, result: recordResult(t, r) };
      return e.own
        ? t('diagnostics:reach.evidence.recordOwn', values)
        : t('diagnostics:reach.evidence.recordOther', { ...values, device: nameOf(r.mac) });
    }
    case 'noLookup':
      return t('diagnostics:reach.evidence.noLookup');
    case 'router':
      return t('diagnostics:reach.evidence.router', { result: lookupResult(t, e.result) });
    case 'routerNotRun':
      return t('diagnostics:reach.evidence.routerNotRun');
    case 'needsDnsLog':
      return t('diagnostics:reach.evidence.needsDnsLog');
    case 'targets':
      return t('diagnostics:reach.evidence.targets', { ips: e.ips.join(', ') });
    case 'conn': {
      const c = e.conn;
      const values = { proto: c.protocol.toUpperCase(), dst: c.dport ? `${c.dst}:${c.dport}` : c.dst };
      if (c.replied === undefined)
        return t('diagnostics:reach.evidence.connTotal', { ...values, bytes: formatBytes(c.bytes ?? 0) });
      if (!c.replied) return t('diagnostics:reach.evidence.connNoReply', values);
      return c.replyBytes
        ? t('diagnostics:reach.evidence.connReplied', { ...values, bytes: formatBytes(c.replyBytes) })
        : t('diagnostics:reach.evidence.connAnswered', values);
    }
    case 'proxy': {
      const p = e.proxy;
      const plugin = t(`proxy:plugin.${p.plugin}`);
      return [
        p.running === false
          ? t('diagnostics:reach.evidence.proxyStopped', { plugin })
          : t('diagnostics:reach.evidence.proxyRunning', { plugin }),
        p.node ? t('diagnostics:reach.evidence.proxyNode', { node: p.node }) : undefined,
        p.delayMs === null
          ? t('diagnostics:reach.evidence.proxyNodeTimeout')
          : p.delayMs !== undefined
            ? t('diagnostics:reach.evidence.proxyDelay', { ms: Math.round(p.delayMs) })
            : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'proxyConn': {
      const c = e.conn;
      return t('diagnostics:reach.evidence.proxyConn', {
        host: c.host,
        // The outermost group first, down to the node.
        chain: [...c.chains].reverse().join(' → '),
        rule: c.rulePayload ? `${c.rule ?? ''} ${c.rulePayload}`.trim() : (c.rule ?? '—'),
      });
    }
    case 'wan':
      return t(e.up ? 'diagnostics:reach.evidence.wanUp' : 'diagnostics:reach.evidence.wanDown');
    case 'ping': {
      const p = e.summary;
      if (p.received > 0)
        return t('diagnostics:reach.evidence.ping', {
          received: p.received,
          sent: p.transmitted,
          ms: round1(p.avg ?? 0),
        });
      if (p.error) return t('diagnostics:reach.evidence.pingError', { error: p.error });
      return t('diagnostics:reach.evidence.pingLost', { sent: p.transmitted || 3 });
    }
    case 'pingNotRun':
      return t('diagnostics:reach.evidence.pingNotRun');
    case 'http': {
      const h = e.probe;
      const ms = Math.round(h.ms);
      if (h.ok)
        return h.status
          ? t('diagnostics:reach.evidence.httpOk', { status: h.status, ms })
          : t('diagnostics:reach.evidence.httpAnswered', { ms });
      const error =
        !h.error || h.error === 'other'
          ? t('diagnostics:reach.httpError.other', { detail: h.detail ?? '—' })
          : t(`diagnostics:reach.httpError.${h.error}`);
      return t('diagnostics:reach.evidence.httpFailed', { error });
    }
    case 'httpNotRun':
      return t('diagnostics:reach.evidence.httpNotRun');
  }
}

export interface ReachHeadline {
  state: MarkState;
  title: string;
  /** The conclusion's summary. */
  detail?: string;
}

export function reachHeadline(t: AppT, d: ReachDiagnosis | undefined, running: boolean): ReachHeadline {
  if (running) return { state: 'running', title: t('diagnostics:reach.headline.running') };
  if (!d) return { state: 'pending', title: t('diagnostics:reach.headline.idle') };
  if (!d.conclusion) return { state: 'ok', title: t('diagnostics:reach.headline.ok') };
  const step = t(`diagnostics:reach.step.${d.conclusion.id}`);
  return {
    state: reachMark(d.level),
    title: t(`diagnostics:reach.headline.${d.level as 'warn' | 'bad'}`, { step }),
    detail: reachSummaryText(t, d.conclusion),
  };
}

/** Same layout as the one-click diagnosis (diagnosisText): title, headline, a blank line, a line per step. */
export function reachText(
  t: AppT,
  lang: AppLanguage,
  r: { router: string; at: number; facts: ReachFacts; diagnosis: ReachDiagnosis },
): string {
  const nameOf = (mac: string) => r.facts.names[mac] ?? mac;
  const title = t('diagnostics:reach.shareText.title', {
    device: r.facts.deviceName,
    host: r.facts.host,
    router: r.router,
    time: formatDayTime(r.at, lang, { year: true }),
  });
  const head = reachHeadline(t, r.diagnosis, false);
  const body = r.diagnosis.steps
    .map((s) => {
      const label = t(`diagnostics:reach.step.${s.id}`);
      const facts = [reachSummaryText(t, s), ...s.evidence.map((e) => reachEvidenceText(t, e, nameOf))];
      const line = t('diagnostics:share.line', { label, facts: facts.join(t('diagnostics:share.separator')) });
      return `${t(`diagnostics:reach.shareText.status.${s.status}`)} ${line}`;
    })
    .join('\n');
  return `${title}\n${[head.title, head.detail].filter(Boolean).join(' — ')}\n\n${body}`;
}
```

- [ ] **Step 5: 运行，确认通过（含 i18n 一致性）**

Run: `npx jest src/features/diagnostics/reach-present.test.ts src/i18n/i18n.test.ts --cacheDirectory E:/tmp/routelink-reach/jest && npm run typecheck`
Expected: PASS；`tsc` 没有错误（如果 `tsc` 报某个 `t()` 的参数类型，检查 JSON 里那个键的 `{{变量}}` 是否和调用一致）。

- [ ] **Step 6: 提交**

```bash
git add src/features/diagnostics/reach-present.ts src/features/diagnostics/reach-present.test.ts src/i18n/locales/en/diagnostics.json src/i18n/locales/zh-CN/diagnostics.json src/i18n/locales/en/errors.json src/i18n/locales/zh-CN/errors.json
git commit -m "feat(diag): texts and share format of the site access check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: 演示路由器（一台 DNS 被拦截、一台正常）

**Files:**
- Modify: `src/api/connection/demo/control.ts`（`DEMO_REACH`、`DEMO_REACH_ADDRESS`、`dnsLog` 补记录）
- Modify: `src/api/connection/demo/connections.ts`（原始连接表和 `/bin/grep`）
- Modify: `src/api/connection/demo/proxy.ts`（`curl -sI` 和 Clash 的 `/connections`）
- Modify: `src/api/connection/demo/handlers.ts`（接上 `conntrackCommands`）
- Test: `src/api/connection/demo/diag.contract.test.ts`、`src/api/connection/demo/proxy.contract.test.ts`

**Interfaces:**
- Consumes: Task 4 `collectReach`；Task 5 `diagnoseReach`；Task 3 `connectionsFor`
- Produces: `DEMO_REACH = { blocked: 'Pixel-9', ok: 'MacBook-Air' }`、`DEMO_REACH_ADDRESS = '198.51.100.80'`（control.ts）；`demoNfConntrack(s: DemoState, now: number): string[]`、`conntrackCommands`（connections.ts）

- [ ] **Step 1: 写失败的契约测试**

`src/api/connection/demo/diag.contract.test.ts` 顶部 import 改为：

```ts
import { diagnoseReach } from '@/features/diagnostics/reach';

import { detectCapabilities } from '../../capabilities';
import { agentEvents, getAgentStatus, type AgentEventType } from '../../services/agent';
import {
  agentLatency,
  agentOutages,
  routerSpeedHistory,
  routerSpeedRun,
  startRouterSpeedtest,
} from '../../services/agent-diag';
import { runTool } from '../../services/diag';
import { detectedPlugins } from '../../services/proxy';
import { collectReach } from '../../services/reach';
import { DemoApConnection, DemoConnection } from './connection';
import { DEMO_REACH, DEMO_REACH_ADDRESS } from './control';
```

文件末尾追加：

```ts
describe('demo site access check (design D)', () => {
  async function reachOf(conn: DemoConnection, hostname: string, host = 'www.example.com') {
    const status = await getAgentStatus(conn);
    const facts = await collectReach(conn, {
      mac: conn.state.devices.find((d) => d.hostname === hostname)!.mac,
      host,
      agent: status.state === 'ok' ? status.info : null,
      proxies: detectedPlugins(await detectCapabilities(conn)),
      now: () => NOW,
    });
    return { facts, d: diagnoseReach(facts) };
  }
  const steps = (d: ReturnType<typeof diagnoseReach>) => d.steps.map((s) => [s.id, s.status, s.summary]);

  it('finds the blocked lookups of one device', async () => {
    const { facts, d } = await reachOf(demo().conn, DEMO_REACH.blocked);
    expect(facts.dns.device[0]).toMatchObject({ name: 'www.example.com', type: 'A', answers: ['0.0.0.0'] });
    expect(d.conclusion).toMatchObject({ id: 'dns', summary: 'dnsBlocked' });
    expect(steps(d)).toEqual([
      ['device', 'ok', 'deviceOk'],
      ['dns', 'bad', 'dnsBlocked'],
      ['connection', 'none', 'noTarget'],
      ['proxy', 'ok', 'proxyOk'],
      ['egress', 'ok', 'httpOk'],
    ]);
  });

  it('passes the normal device, its connection answered', async () => {
    const { facts, d } = await reachOf(demo().conn, DEMO_REACH.ok, 'https://www.example.com/a');
    expect(facts.host).toBe('www.example.com');
    expect(facts.connections).toMatchObject({ targets: [DEMO_REACH_ADDRESS], source: 'raw' });
    expect(facts.connections.list[0]).toMatchObject({ dst: DEMO_REACH_ADDRESS, dport: 443, replied: true });
    expect(d.level).toBe('ok');
    expect(steps(d).map((s) => s[1])).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
  });

  it('blames the device that is blocked from the internet', async () => {
    const { d } = await reachOf(demo().conn, 'Smart-Plug');
    expect(d.conclusion).toMatchObject({ id: 'device', summary: 'paused' });
  });

  it('falls back to the router’s own lookup without the plugin', async () => {
    const { conn } = demo();
    conn.state.agent.installed = false;
    const { facts, d } = await reachOf(conn, DEMO_REACH.blocked);
    expect(facts.dns.logged).toBe(false);
    expect(d.steps[1]).toMatchObject({ status: 'ok', summary: 'routerResolved' });
    expect(d.steps[1].evidence[0]).toEqual({ kind: 'needsDnsLog' });
  });
});
```

`src/api/connection/demo/proxy.contract.test.ts` 的 `describe('proxy plugins on the demo router', …)` 里追加：

```ts
  it('OpenClash: the core’s connections of a host', async () => {
    const list = await PROXY_SERVICES.openclash.connectionsFor!(demo(), 'github.com');
    expect(list).toEqual([
      expect.objectContaining({ host: 'github.com', chains: ['HK 01', 'Auto', 'Proxy'], rule: 'DomainSuffix' }),
    ]);
  });
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/connection/demo/diag.contract.test.ts src/api/connection/demo/proxy.contract.test.ts --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，`DEMO_REACH` 没有导出；补上之后 DNS 步骤也会失败（演示路由器还没有这些记录）。

- [ ] **Step 3: 演示 DNS 记录**

`src/api/connection/demo/control.ts`，在 `const DNS_STEP = 5 * MINUTE;` 之前加：

```ts
/**
 * Site access check (design D): the ad filter blocks every name one device looks up, another device's
 * lookups resolve to one address. Added for any searched name, so a user can type any site in demo mode;
 * only when the search is for one device, so the DNS pages without a device filter stay as they were.
 */
export const DEMO_REACH = { blocked: 'Pixel-9', ok: 'MacBook-Air' } as const;
export const DEMO_REACH_ADDRESS = '198.51.100.80';
const HOST_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;

function reachLookups(ctx: Ctx, q: string, only: number | undefined) {
  if (only === undefined || !HOST_NAME.test(q)) return [];
  const d = ctx.state.devices[only];
  const blocked = d.hostname === DEMO_REACH.blocked;
  if (!blocked && d.hostname !== DEMO_REACH.ok) return [];
  return [170, 530].flatMap((ago) => [
    {
      ts: ctx.now - ago,
      mac: d.mac,
      name: q,
      type: 'A',
      rcode: 'NOERROR',
      answers: [blocked ? '0.0.0.0' : DEMO_REACH_ADDRESS],
    },
    { ts: ctx.now - ago, mac: d.mac, name: q, type: 'AAAA', rcode: 'NOERROR', answers: blocked ? ['::'] : [] },
  ]);
}
```

在 `dnsLog` 里，`records.sort((a, b) => b.ts - a.ts);` 之前加：

```ts
  records.push(...reachLookups(ctx, q, only).filter((r) => r.ts >= start && r.ts < end));
```

- [ ] **Step 4: 演示原始连接表**

`src/api/connection/demo/connections.ts`，顶部加 import：

```ts
import { DEMO_REACH, DEMO_REACH_ADDRESS } from './control';
```

文件末尾追加：

```ts
interface Entry {
  layer4: string;
  src: string;
  sport: number;
  dst: string;
  dport: number;
  bytes: number;
  packets: number;
  timeout: number;
}

/** A luci-style entry as the kernel prints it: a quarter of the bytes out, the rest back through the WAN. */
function rawLine(c: Entry): string {
  const out = Math.round(c.bytes / 4);
  const outPackets = Math.max(1, Math.round(c.packets / 3));
  const tcp = c.layer4 === 'tcp';
  return [
    `ipv4     2 ${c.layer4.padEnd(8)} ${tcp ? 6 : 17} ${c.timeout}${tcp ? ' ESTABLISHED' : ''}`,
    `src=${c.src} dst=${c.dst} sport=${c.sport} dport=${c.dport} packets=${outPackets} bytes=${out}`,
    `src=${c.dst} dst=${WAN_IP} sport=${c.dport} dport=${c.sport} packets=${Math.max(1, c.packets - outPackets)} bytes=${c.bytes - out}`,
    '[ASSURED] mark=0 zone=0 use=2',
  ].join(' ');
}

/** /proc/net/nf_conntrack of the demo router; the normal device of the site access check reaches its site. */
export function demoNfConntrack(s: DemoState, now: number): string[] {
  const lines = (demoConntrack(s, now).result as unknown as Entry[]).map(rawLine);
  const ok = s.devices.find((d) => d.hostname === DEMO_REACH.ok);
  if (ok?.online) {
    lines.push(
      rawLine({
        layer4: 'tcp',
        src: ok.ip,
        sport: 52_344,
        dst: DEMO_REACH_ADDRESS,
        dport: 443,
        bytes: 184_000,
        packets: 160,
        timeout: 7_380,
      }),
    );
  }
  return lines;
}

type Exec = (s: DemoState, args: string[], now: number) => { code: number; stdout?: string; stderr?: string };

/** `grep -F "src=<ip> " /proc/net/nf_conntrack` (services/conntrack.ts getDeviceConntrack). */
export const conntrackCommands: Record<string, Exec> = {
  '/bin/grep': (s, args, now) => {
    if (args.length !== 3 || args[0] !== '-F' || args[2] !== '/proc/net/nf_conntrack')
      return { code: 2, stderr: 'grep: unsupported\n' };
    const lines = demoNfConntrack(s, now).filter((l) => l.includes(args[1]));
    return lines.length ? { code: 0, stdout: `${lines.join('\n')}\n` } : { code: 1 };
  },
};
```

`src/api/connection/demo/handlers.ts`：import 行改为

```ts
import { conntrackCommands, demoConntrack, demoReverseDns } from './connections';
```

`files` 对象里 `...diagCommands('gateway'),` 之后加一行 `...conntrackCommands,`。

- [ ] **Step 5: 演示 HTTPS 检查和 Clash 连接**

`src/api/connection/demo/proxy.ts`，在 `const reply = …` 之前加：

```ts
/** `curl -sI` from the router (design D): names under .invalid do not resolve, every other site answers. */
function httpHead(url: string | undefined) {
  const host = /^https?:\/\/([^/:]+)/.exec(url ?? '')?.[1] ?? '';
  return host.endsWith('.invalid') ? { code: 6, stdout: '000' } : { code: 0, stdout: '200' };
}

/** What the Clash core reports under /connections: the laptop on GitHub through the proxy, Baidu direct. */
function clashConnections(s: DemoState) {
  const laptop = s.devices.find((d) => d.hostname === 'MacBook-Air');
  const conn = (id: string, host: string, ip: string, chains: string[], rule: string, rulePayload: string) => ({
    id,
    metadata: {
      network: 'tcp',
      type: 'Redir',
      sourceIP: laptop!.ip,
      destinationIP: ip,
      sourcePort: '52101',
      destinationPort: '443',
      host,
    },
    upload: 18_200,
    download: 942_000,
    start: '2026-12-23T08:10:00Z',
    chains,
    rule,
    rulePayload,
  });
  return {
    downloadTotal: 0,
    uploadTotal: 0,
    connections: laptop?.online
      ? [
          conn('c1', 'github.com', '198.51.100.81', ['HK 01', 'Auto', 'Proxy'], 'DomainSuffix', 'github.com'),
          conn('c2', 'www.baidu.com', '198.51.100.82', ['DIRECT'], 'GeoSite', 'cn'),
        ]
      : [],
  };
}
```

在 `curl` 函数开头（`const url = args[args.length - 1];` 之后）加：

```ts
  if (args[0] === '-sI') return httpHead(url);
```

在 `if (method === 'GET' && m[2] === '/proxies') return reply(200, clashProxies(s));` 之后加：

```ts
  if (method === 'GET' && m[2] === '/connections') return reply(200, clashConnections(s));
```

- [ ] **Step 6: 运行，确认通过（含原有演示测试）**

Run: `npx jest src/api/connection/demo src/api/services/traffic-report.test.ts src/features/control --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: PASS。新加的 4 + 1 个契约测试通过，原有的 DNS 页、去向、连接页相关测试不受影响（补的记录只在"按设备 + 按域名"搜索时出现）。

- [ ] **Step 7: 提交**

```bash
git add src/api/connection/demo/control.ts src/api/connection/demo/connections.ts src/api/connection/demo/proxy.ts src/api/connection/demo/handlers.ts src/api/connection/demo/diag.contract.test.ts src/api/connection/demo/proxy.contract.test.ts
git commit -m "feat(demo): a blocked and a normal device for the site access check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: 界面（结果页、设备详情入口、网络诊断入口）

**Files:**
- Create: `src/features/diagnostics/useReach.ts`
- Create: `src/app/(tabs)/(overview,devices,wireless,network,more)/network/diagnostics/reach.tsx`
- Modify: `src/features/diagnostics/DiagnosticsSection.tsx`
- Modify: `src/features/devices/DeviceDetail.tsx`
- Modify: `src/features/navigation/catalog.ts`
- Test: `src/features/diagnostics/reach-screens.test.tsx`

**Interfaces:**
- Consumes: Task 4 `collectReach`、`normalizeReachHost`、`ReachFacts`；Task 5 `diagnoseReach`、`ReachDiagnosis`、`ReachStep`；Task 6 全部 present 函数；现有 `useAgentStatus`、`useCapabilities`、`useClients`、`detectedPlugins`、`useActiveRouter`、`useOpenPage`、`StatusMark`、`statusColor`
- Produces:
  - `interface ReachTarget { mac: string; host: string }`
  - `useReach(target: ReachTarget | null): { facts?: ReachFacts; diagnosis?: ReachDiagnosis; error?: unknown; finishedAt?: number; running: boolean; rerun(): void }`
  - 路由 `/network/diagnostics/reach?mac=&host=`（两个参数都合法时打开就开始诊断）

- [ ] **Step 1: 写失败的界面测试**

`src/features/diagnostics/reach-screens.test.tsx`：

```tsx
/**
 * Smoke tests of the site access check against the demo router: the result page opened from a device,
 * the form, the entry in the Network tab and the row in the device sheet.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Share } from 'react-native';

import { DEMO_REACH } from '@/api/connection/demo/control';
import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { getClients } from '@/api/services/clients';
import ReachCheck from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/diagnostics/reach';
import { DeviceContent } from '@/features/devices/DeviceDetail';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

import { DiagnosticsSection } from './DiagnosticsSection';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/features/navigation/tabs', () => ({
  ...jest.requireActual('@/features/navigation/tabs'),
  useOpenPage: () => mockPush,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, headerRight }: { children: ReactNode; headerRight?: ReactNode }) =>
      createElement(View, null, headerRight, children),
    HeaderButton: ({ onPress, accessibilityLabel }: { onPress(): void; accessibilityLabel: string }) =>
      createElement(Text, { onPress }, `header:${accessibilityLabel}`),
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

const macOf = (hostname: string) => getDemoConnection().state.devices.find((d) => d.hostname === hostname)!.mac;

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
});

describe('site access check', () => {
  it('checks at once when opened from a device, shows the evidence and shares the text', async () => {
    mockParams = { mac: macOf(DEMO_REACH.blocked), host: 'www.example.com' };
    await render(wrap(<ReachCheck />));
    await waitFor(() => expect(screen.getByText('The problem may be at: DNS lookup')).toBeTruthy(), {
      timeout: 8_000,
    });
    expect(screen.getAllByText(/^The name is blocked/).length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByTestId('reach-step-dns'));
    expect(screen.getAllByText(/looked up www\.example\.com \(A\): 0\.0\.0\.0$/).length).toBeGreaterThan(0);

    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    share.mockClear();
    await fireEvent.press(screen.getByText('header:Share the results'));
    expect(share.mock.calls[0][0]).toMatchObject({
      message: expect.stringMatching(/^RouteLink site access check · Pixel-9 → www\.example\.com · Demo router · /),
    });
  }, 20_000);

  it('asks for a device and a site, then checks', async () => {
    await render(wrap(<ReachCheck />));
    await fireEvent.press(screen.getByTestId('reach-run'));
    expect(screen.getByText('Choose a device first')).toBeTruthy();
    expect(screen.getByText('Enter a domain name such as www.example.com')).toBeTruthy();

    await waitFor(() => expect(screen.getByTestId('reach-device')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('reach-device'));
    await waitFor(() => expect(screen.getByText(DEMO_REACH.ok)).toBeTruthy());
    await fireEvent.press(screen.getByText(DEMO_REACH.ok));
    await fireEvent.changeText(screen.getByTestId('reach-host'), 'https://www.example.com/page');
    await fireEvent.press(screen.getByTestId('reach-run'));
    await waitFor(() => expect(screen.getByText('Nothing wrong found')).toBeTruthy(), { timeout: 8_000 });
  }, 20_000);

  it('has an entry in the Network tab', async () => {
    await render(wrap(<DiagnosticsSection />));
    await fireEvent.press(screen.getByText('Site access check'));
    expect(mockPush).toHaveBeenCalledWith('/network/diagnostics/reach');
  });

  it('opens from the device sheet with the typed site', async () => {
    const clients = await getClients(getDemoConnection());
    const pixel = clients.find((c) => c.mac === macOf(DEMO_REACH.blocked))!;
    await render(wrap(<DeviceContent client={pixel} clients={clients} />));
    await fireEvent.press(screen.getByTestId('device-reach'));
    await fireEvent.changeText(screen.getByTestId('prompt-input'), 'not a site');
    await fireEvent.press(screen.getByText('Check'));
    expect(screen.getByText('Enter a domain name such as www.example.com')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('prompt-input'), 'https://WWW.example.com/watch?v=1');
    await fireEvent.press(screen.getByText('Check'));
    expect(mockPush).toHaveBeenCalledWith(
      `/network/diagnostics/reach?mac=${encodeURIComponent(pixel.mac)}&host=www.example.com`,
    );
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/features/diagnostics/reach-screens.test.tsx --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: FAIL，找不到 `network/diagnostics/reach` 模块。

- [ ] **Step 3: hook**

`src/features/diagnostics/useReach.ts`：

```ts
import { useEffect, useState } from 'react';

import type { RouterConnection } from '@/api/connection/types';
import { detectedPlugins, type ProxyPlugin } from '@/api/services/proxy';
import { collectReach, type ReachFacts } from '@/api/services/reach';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useAgentStatus } from '@/hooks/agent-queries';
import { useCapabilities } from '@/hooks/router-queries';

import { diagnoseReach, type ReachDiagnosis } from './reach';

export interface ReachTarget {
  mac: string;
  host: string;
}

interface Run {
  round: number;
  target: ReachTarget;
  conn: RouterConnection;
  facts?: ReachFacts;
  diagnosis?: ReachDiagnosis;
  error?: unknown;
  finishedAt: number;
}

export interface ReachRun {
  facts?: ReachFacts;
  diagnosis?: ReachDiagnosis;
  error?: unknown;
  finishedAt?: number;
  /** A target is set and its result has not come yet. */
  running: boolean;
  rerun(): void;
}

/**
 * Runs the site access check (design D) for `target` once the plugin status and the capabilities are
 * known, and again on `rerun`. A run superseded by another target, round or router is dropped.
 */
export function useReach(target: ReachTarget | null): ReachRun {
  const { connection } = useActiveRouter();
  const status = useAgentStatus();
  const caps = useCapabilities();
  const [round, setRound] = useState(0);
  const [run, setRun] = useState<Run | null>(null);
  const agent = status.data?.state === 'ok' ? status.data.info : null;
  const agentKnown = status.data !== undefined || status.isError;
  // A router whose capabilities cannot be read is checked without proxies.
  const proxies = caps.data ? detectedPlugins(caps.data).join(',') : caps.isError ? '' : undefined;

  useEffect(() => {
    if (!target || !connection || !agentKnown || proxies === undefined) return;
    let alive = true;
    const plugins = (proxies ? proxies.split(',') : []) as ProxyPlugin[];
    const finish = (r: Pick<Run, 'facts' | 'diagnosis' | 'error'>) => {
      if (alive) setRun({ round, target, conn: connection, finishedAt: Date.now(), ...r });
    };
    collectReach(connection, { mac: target.mac, host: target.host, agent, proxies: plugins })
      .then((facts) => finish({ facts, diagnosis: diagnoseReach(facts) }))
      .catch((error: unknown) => finish({ error }));
    return () => {
      alive = false;
    };
  }, [round, target, connection, agent, agentKnown, proxies]);

  const current = run && run.round === round && run.target === target && run.conn === connection ? run : null;
  return {
    facts: current?.facts,
    diagnosis: current?.diagnosis,
    error: current?.error,
    finishedAt: current?.finishedAt,
    running: !!target && !current,
    rerun: () => setRound((r) => r + 1),
  };
}
```

- [ ] **Step 4: 结果页**

`src/app/(tabs)/(overview,devices,wireless,network,more)/network/diagnostics/reach.tsx`：

```tsx
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, Share, StyleSheet, View } from 'react-native';

import { normalizeReachHost } from '@/api/services/reach';
import type { ReachStep } from '@/features/diagnostics/reach';
import {
  reachEvidenceText,
  reachHeadline,
  reachMark,
  reachSummaryText,
  reachText,
} from '@/features/diagnostics/reach-present';
import { StatusMark, statusColor } from '@/features/diagnostics/StatusMark';
import { useReach, type ReachTarget } from '@/features/diagnostics/useReach';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { useClients } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { describeError } from '@/ui/errorText';
import { Banner, EmptyState } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { HeaderButton, Screen } from '@/ui/Screen';
import { SelectSheet } from '@/ui/SelectSheet';
import { TextField } from '@/ui/TextField';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';
import { formatClock } from '@/utils/dates';

/** Site access check (design D): why one device cannot open one site, step by step. Read-only. */
export default function ReachCheck() {
  const t = useT();
  const lang = useLang();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ mac?: string; host?: string }>();
  const { router, connection } = useActiveRouter();
  const clients = useClients();
  const [mac, setMac] = useState(params.mac ?? '');
  const [input, setInput] = useState(params.host ?? '');
  const [checked, setChecked] = useState(false);
  const [picking, setPicking] = useState(false);
  // Opened from a device with a site: check at once.
  const [target, setTarget] = useState<ReachTarget | null>(() => {
    const host = params.host ? normalizeReachHost(params.host) : null;
    return params.mac && host ? { mac: params.mac, host } : null;
  });
  const reach = useReach(target);
  const list = clients.data ?? [];
  const client = list.find((c) => c.mac === mac);
  const host = normalizeReachHost(input);
  const head = reachHeadline(t, reach.diagnosis, reach.running);
  const busy = !!target && reach.running;
  const nameOf = (m: string) => reach.facts?.names[m] ?? m;

  const run = () => {
    setChecked(true);
    if (!mac || !host) return;
    if (target && target.mac === mac && target.host === host) reach.rerun();
    else setTarget({ mac, host });
  };
  const share = () => {
    if (!reach.facts || !reach.diagnosis) return;
    const name = router?.isDemo ? t('demoRouter') : (router?.name ?? '');
    const at = Math.floor((reach.finishedAt ?? Date.now()) / 1000);
    void Share.share({
      message: reachText(t, lang, { router: name, at, facts: reach.facts, diagnosis: reach.diagnosis }),
    });
  };

  return (
    <Screen
      title={t('diagnostics:reach.title')}
      headerRight={
        reach.diagnosis && !busy ? (
          <HeaderButton
            icon="share"
            onPress={share}
            accessibilityLabel={t('diagnostics:reach.share')}
            testID="reach-share"
          />
        ) : undefined
      }>
      {!connection ? (
        <EmptyState icon="router" title={t('errors:connection.offline')} />
      ) : (
        <>
          <ListSection>
            <ListRow
              title={t('diagnostics:reach.form.device')}
              icon="devices"
              value={client?.name ?? (mac || t('diagnostics:reach.form.chooseDevice'))}
              chevron
              onPress={() => setPicking(true)}
              testID="reach-device"
            />
          </ListSection>
          {checked && !mac ? (
            <AppText variant="footnote" tone="danger" style={styles.footer}>
              {t('diagnostics:reach.form.needDevice')}
            </AppText>
          ) : null}
          <GlassCard contentStyle={styles.form}>
            <TextField
              label={t('diagnostics:reach.form.host')}
              value={input}
              onChangeText={setInput}
              placeholder={t('diagnostics:reach.prompt.placeholder')}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={run}
              error={checked && !host ? t('diagnostics:reach.prompt.invalid') : undefined}
              testID="reach-host"
            />
            <GlassButton
              label={busy ? t('diagnostics:reach.form.running') : t('diagnostics:reach.form.run')}
              icon="search"
              loading={busy}
              disabled={busy}
              onPress={run}
              testID="reach-run"
            />
          </GlassCard>

          {target ? (
            <>
              <GlassCard contentStyle={styles.head} testID="reach-headline">
                <View style={styles.headRow}>
                  <StatusMark state={head.state} size={36} />
                  <View style={styles.flex}>
                    <AppText
                      variant="title"
                      style={
                        head.state !== 'running' && head.state !== 'pending'
                          ? { color: statusColor(colors, head.state) }
                          : undefined
                      }>
                      {head.title}
                    </AppText>
                    {head.detail ? (
                      <AppText variant="subhead" tone="secondary">
                        {head.detail}
                      </AppText>
                    ) : null}
                    <AppText variant="footnote" tone="secondary">
                      {busy
                        ? t('diagnostics:reach.progress')
                        : reach.finishedAt
                          ? t('diagnostics:reach.finished', { time: formatClock(Math.floor(reach.finishedAt / 1000)) })
                          : ''}
                    </AppText>
                  </View>
                </View>
              </GlassCard>
              {reach.error ? (
                <Banner
                  tone="error"
                  text={t('diagnostics:reach.failed', { reason: describeError(t, reach.error).title })}
                />
              ) : null}
              {reach.diagnosis && !busy ? (
                <ListSection footer={t('diagnostics:reach.footer')}>
                  {reach.diagnosis.steps.map((step) => (
                    <StepRow key={step.id} step={step} nameOf={nameOf} />
                  ))}
                </ListSection>
              ) : null}
            </>
          ) : (
            <AppText variant="footnote" tone="tertiary" style={styles.footer}>
              {t('diagnostics:reach.footer')}
            </AppText>
          )}

          <SelectSheet
            visible={picking}
            title={t('diagnostics:reach.form.chooseDevice')}
            value={mac}
            options={list.map((c) => ({ value: c.mac, label: c.name, detail: c.online ? c.ipv4 : t('offline') }))}
            onSelect={(m) => {
              setMac(m);
              setPicking(false);
            }}
            onCancel={() => setPicking(false)}
          />
        </>
      )}
    </Screen>
  );
}

/** One step: status, summary and, on tap, the evidence behind it. */
function StepRow({ step, nameOf }: { step: ReachStep; nameOf: (mac: string) => string }) {
  const t = useT();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const mark = reachMark(step.status);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen(!open)}
      style={styles.step}
      testID={`reach-step-${step.id}`}>
      <View style={styles.stepHead}>
        <StatusMark state={mark} />
        <View style={styles.flex}>
          <AppText variant="body">{t(`diagnostics:reach.step.${step.id}`)}</AppText>
          <AppText variant="footnote" tone="secondary">
            {reachSummaryText(t, step)}
          </AppText>
        </View>
        {step.status !== 'ok' ? (
          <AppText variant="footnote" weight="600" style={{ color: statusColor(colors, mark) }}>
            {t(`diagnostics:reach.status.${step.status}`)}
          </AppText>
        ) : null}
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} color={colors.textTertiary} />
      </View>
      {open
        ? step.evidence.map((e, i) => (
            <AppText key={`${e.kind}-${i}`} variant="footnote" tone="secondary" style={styles.evidence} selectable>
              {reachEvidenceText(t, e, nameOf)}
            </AppText>
          ))
        : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.m },
  head: { gap: spacing.m },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.m },
  flex: { flex: 1, gap: 2 },
  footer: { marginHorizontal: spacing.l },
  step: { paddingHorizontal: spacing.l, paddingVertical: spacing.m, gap: spacing.s },
  stepHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.m },
  evidence: { marginLeft: 26 + spacing.m },
});
```

- [ ] **Step 5: 两个入口和页面搜索**

`src/features/diagnostics/DiagnosticsSection.tsx`：在"诊断工具"那一行（`testID="network-diag-tools"` 的 `ListRow`）之后加：

```tsx
      <ListRow
        title={t('diagnostics:entries.reach')}
        subtitle={t('diagnostics:entries.reachHint')}
        icon="globe"
        chevron
        onPress={() => nav.push('/network/diagnostics/reach')}
        testID="network-reach"
      />
```

`src/features/devices/DeviceDetail.tsx`：

1. import 区在 `import type { Client } from '@/api/services/clients';` 之后加 `import { normalizeReachHost } from '@/api/services/reach';`
2. `type Dialog = null | 'rename' | 'static' | 'release' | 'kick' | 'block' | 'unblock';` 改为 `type Dialog = null | 'rename' | 'static' | 'release' | 'kick' | 'block' | 'unblock' | 'reach';`
3. "操作"分区里，`testID="device-connections"` 那个条件块（`{client.online && client.ipv4 ? (…) : null}`）之后加：

```tsx
        <ListRow
          icon="globe"
          title={t('diagnostics:reach.deviceRow')}
          chevron
          onPress={() => setDialog('reach')}
          testID="device-reach"
        />
```

4. 改名的 `PromptSheet`（`visible={dialog === 'rename'}`）之后加：

```tsx
      <PromptSheet
        visible={dialog === 'reach'}
        title={t('diagnostics:reach.prompt.title')}
        placeholder={t('diagnostics:reach.prompt.placeholder')}
        hint={t('diagnostics:reach.prompt.hint')}
        confirmLabel={t('diagnostics:reach.prompt.run')}
        inputProps={{ keyboardType: 'url', autoCapitalize: 'none', autoCorrect: false }}
        validate={(v) => (normalizeReachHost(v) ? undefined : t('diagnostics:reach.prompt.invalid'))}
        onCancel={close}
        onSubmit={(v) => {
          close();
          const host = normalizeReachHost(v)!;
          openPage(`/network/diagnostics/reach?mac=${encodeURIComponent(client.mac)}&host=${encodeURIComponent(host)}`);
        }}
      />
```

`src/features/navigation/catalog.ts`：在 `path: '/network/diagnostics/tools'` 那一项之后加：

```ts
  {
    title: 'diagnostics:entries.reach',
    icon: 'globe',
    path: '/network/diagnostics/reach',
    section: 'tabs.network',
    keywords: ['dns', 'website', '网站', '打不开'],
    ...R,
  },
```

- [ ] **Step 6: 运行，确认通过**

Run: `npx jest src/features/diagnostics src/features/navigation --cacheDirectory E:/tmp/routelink-reach/jest`
Expected: PASS（新的 4 个界面测试、原有诊断界面测试、`catalog.test.ts` 检查新路由文件存在且标题两种语言都有）。

如果 `DeviceContent` 的测试因为它里面别的分区（流量、在线提醒）在演示模式下报错，先看报错是哪个 hook，再在本测试文件里补对应的 `jest.mock`；不要改 `DeviceDetail.tsx` 去迁就测试。

- [ ] **Step 7: 类型检查和 lint**

Run: `npm run typecheck && npx expo lint --max-warnings 0`
Expected: 两个都没有错误和警告。若 `react-hooks/exhaustive-deps` 对 `useReach` 的依赖有意见，按提示补依赖（不要加 eslint-disable）。

- [ ] **Step 8: 提交**

```bash
git add src/features/diagnostics/useReach.ts "src/app/(tabs)/(overview,devices,wireless,network,more)/network/diagnostics/reach.tsx" src/features/diagnostics/DiagnosticsSection.tsx src/features/devices/DeviceDetail.tsx src/features/navigation/catalog.ts src/features/diagnostics/reach-screens.test.tsx
git commit -m "feat(diag): site access check page, from a device or the Network tab

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: 收尾

**Files:**
- Modify: `docs/superpowers/plans/2026-12-30-homelab-d-reach.md`（本文件末尾的执行记录）

- [ ] **Step 1: 全量门禁**

Run（缓存放 E 盘）:

```bash
export TMP=E:/tmp/routelink-reach TEMP=E:/tmp/routelink-reach
scripts/verify.sh
```

Expected: typecheck、`eslint --max-warnings 0`、jest 全部通过。

- [ ] **Step 2: 演示模式里看一遍（可选，需要开发版 App）**

在 Android 模拟器上用自己的 AVD 和端口（共享模拟器会装上别的会话的包）：演示模式 → 设备 → `Pixel-9` → "诊断访问…" → 输入 `www.youtube.com` → 结果页标题"问题可能在：DNS 解析"，展开 DNS 一步看到 `0.0.0.0`；`MacBook-Air` 同样操作得到"没有发现问题"；"网络 → 诊断 → 访问诊断"能选设备。截图不进仓库。

- [ ] **Step 3: 写执行记录，删掉临时目录，提交**

在本文件末尾的表格里填写实际情况（和计划不同的地方、遗留问题），然后：

```bash
rm -rf E:/tmp/routelink-reach
git add docs/superpowers/plans/2026-12-30-homelab-d-reach.md
git commit -m "docs: execution notes for the site access check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

不推送；PR 等用户说了再开。

---

## 执行记录（实施过程中填写）

| 项目 | 结论 |
|---|---|
| 路由器上能执行的命令 | 对照 openwrt/luci 的 ACL 复核：rpcd / cgi-io 按程序路径或完整命令行放行 `file exec`。默认放行 `/bin/ping`、`/usr/bin/nslookup`、`/bin/traceroute`，**不放行** `/bin/grep`、`/usr/bin/curl`、`/bin/uclient-fetch`。§0.1、§0.2 和 `httpProbe` 注释里"root 能跑"的说法不对：默认路由器上原始连接表读不到（退回 LuCI 连接列表，回包"未知"），HTTPS 检查不运行（只看 ping）。降级路径都有测试，不会因此判成 `bad`。演示路由器按"已放行"模拟，能看到完整结果。 |
| HTTPS 检查 | 路由器缺 TLS 库（uclient-fetch 报 "SSL support not available"）或缺 CA 文件（curl 退出码 77）按"没检查"处理；TLS 握手失败只判 `warn`（对端在 TCP 层有回应），不判"连不上"。 |
| MAC 过滤 | 只按设备所在的 SSID 判断：`deny` 命中总算；`allow` 列表没有它，只在它所在的 SSID 上算；SSID 未知（通常是离线设备）时，只有每个 SSID 都拒绝它才算。跳过已禁用的 SSID，同名 SSID 去重。 |
| 代理节点超时 | 改 §0.6：只有这台设备访问该域名的连接确实走这个节点时才判 `bad`；看不到连接（SSR Plus / Passwall 没有 `connectionsFor`，或 OpenClash 当前没有连接）时只判 `warn`（`nodeTimeoutMaybe`）。 |
| NXDOMAIN 文案 | dnsmasq 类过滤（adblock、`local=/x/`）也回 NXDOMAIN，文案改为"不存在，或网络上的过滤器回答它不存在"。 |
| 分享文本 | 不带其他设备的 DNS 记录（会带出它们的名字或 MAC 和查询内容），只在页面上显示。 |
| 结果页 | 结果卡片标明检查的设备和域名；检查出错时有单独的失败标题；插件状态刷新（存储、提交时间变化）不再触发重跑。 |
| 性能 | 连接表的读取接在 DNS 之后、与代理和出口探测并行，不再等 ping 和 HTTPS 检查结束。 |
| 演示 / 真机 | 只跑了单元、组件和演示契约测试；没有在真路由器或模拟器上看过（第 2 步未做）。 |
