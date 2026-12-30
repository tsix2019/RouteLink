# 统一时间线（借鉴 homelab-os · E）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 设计文档：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"设计"）§E，以及 §0 总体、§测试。
> 同批计划：F（WAN 地址变化记录）、G（流量异常检测）各自单独成计划、单独 PR，E 先做。

**Goal:** 把插件的全部事件和断网记录合成一条按天分页、可按类别和设备筛选的时间线：新页面 `more/timeline`、概览页"最近动态"卡片、设备详情里这台设备的最近动态。

**Architecture:** 数据只从插件读（`routelink events` 不带 `types` + `routelink outages`），App 不存副本。`src/api/services/timeline.ts` 分页取一段时间的原始事件和断网记录；`src/features/timeline/model.ts` 是纯函数（分组、去重、合并、按日历日取范围）；`src/features/timeline/text.ts` 把行变成文字和图标；界面三处共用 `TimelineSection` / 同一套文字函数。

**Tech Stack:** TypeScript、React Native 0.86 / Expo SDK 57、Expo Router、React Query（`useRouterQuery`）、i18next、jest-expo + @testing-library/react-native 14。

## Global Constraints

- 分层只向下依赖：界面（`src/app`、`src/features/*`、`src/ui`）→ hooks（`src/hooks`）→ services（`src/api/services`）→ `RouterConnection`。界面不直接调 ubus。
- **调 `routelink events` 时不传 `types`**：routelinkd 对不认识的类型名整次返回 `INVALID_ARGUMENT`（`openwrt/routelinkd/src/sys/api.c` `m_events`），按类别筛选一律在 App 里做。
- 不改 `AGENT_API`；不调用 `wan_addresses`（F 的计划接上地址文字）；不在本计划扩展 `AgentEventType` 联合类型（F、G 的计划各自加），时间线按字符串类型名分组。
- 跨计划约定（F、G 会产生、E 先认）：事件类型 `wan_address`（`value` = 原因，1 重拨后 / 2 运行中更换）、`traffic_spike`、`upload_high`、`conns_high`（ubus 输出多 `value` 和布尔 `severe`）。旧插件不会发这些类型。
- 分组（设计 §E）：`presence`（device_new / online / offline）、`wifi`（wifi_connect / disconnect）、`wan`（wan_up / down、断网、地址变化）、`limits`（quota_warn / quota_exceeded / quota_reset；`limit_applied` 不显示）、`anomaly`（G 的三种）、`system`（daemon_start、time_jump、commit_failed、data_recovered）。未知类型丢弃。
- 合并：同一设备、同一组、相邻两条间隔 ≤ 10 分钟（600 秒）的事件合并成一行，展开看明细。
- 分页按天，用日历日（`new Date(y, m, d - n)`），不用 `86400` 相减。按手机所在时区取日（和 App 其他按天的页面一致）。
- 没装插件（`useAgentStatus().data.state !== 'ok'`）时更多页入口、概览卡片、设备详情分区都不显示。
- 保留期跟随插件：最早能翻到 `info.retention.eventDays` 天前（缺失时按 90）。
- 演示模式只替换 `RouterConnection`：新调用都要在演示路由器上可用，并有契约测试（`src/api/connection/demo/*.contract.test.ts`）。
- i18n：新命名空间 `timeline`，`en` 和 `zh-CN` 同键、无空串、同插值变量（`src/i18n/i18n.test.ts` 把关）；断网原因复用 `diagnostics:latency.cause.*`。
- 代码和代码注释用英文；本计划用中文。
- jest 时区固定为 `Asia/Shanghai`（`jest.config.js`），日期测试按这个时区写期望值。
- 大文件放 E 盘：jest 缓存用 `--cacheDirectory E:/tmp/routelink-timeline/jest`，需要时 `TMP=E:/tmp/routelink-timeline TEMP=E:/tmp/routelink-timeline`；全部完成后删除 `E:/tmp/routelink-timeline`。
- 本计划不需要 Docker 测试路由器，不要启动或重建它们。
- 每个任务结束跑本任务的 jest 文件；最后一个任务跑 `scripts/verify.sh`（typecheck + `eslint --max-warnings 0` + 全部 jest）。

---

## 0. 和设计不同或设计没写到的决定

1. **断网记录和 WAN 事件去重**。插件的 `outages` 里原因为 `wan_down` / `redial` 的断网，同时会有 `wan_down` / `wan_up` 事件。时间线把每次断网显示成一行（原因 + 时长），落在这类断网 `[start − 60 s, end + 60 s]` 里的无设备 `wan_down` / `wan_up` 事件不再单独显示；`upstream`（上游不通）断网没有对应事件，不去重。断网行不参与合并，并且会切断它前后 WAN 事件的合并。
2. **合并的"相邻"**指同一（组，设备）的事件流里前后两条，不要求在全局列表里挨着：别的设备的事件穿插其中，不影响这台设备的合并。合并行排在它最新一条事件的时间。没有设备的事件（WAN、插件）按"无设备"视为同一设备。
3. **按类别筛选在 App 里做**（见 Global Constraints 第 2 条）；按设备筛选用 `events` 的 `mac` 参数在插件里做，带 `mac` 时不读断网记录（断网不属于某台设备）。
4. **断网记录只在插件有 `latency` 能力时读**（`info.capabilities.includes('latency')`），只保留开始时间落在当天的断网。
5. **一天最多读 3000 条事件**（每次 1000 条，插件的上限 `MAX_EVENTS_OUT`），超出时页脚注明只显示最近的 3000 条。页面一次渲染 150 行，"再显示 N 行"继续。概览卡片和设备分区只读最近 7 天的最新 200 条。
6. **不使用 `src/ui/charts/StripTimeline.tsx`**：它是按列聚合的 DNS 刻度条，时间线要的是逐行可读、可展开的列表，用 `ListSection` / `ListRow`。
7. **设备详情**放一个"最近动态"分区：这台设备最近 7 天的前 3 行，加一行"全部动态"进入按这台设备筛选的时间线页（`/more/timeline?mac=…`）。设备流量页（`network/traffic/[mac]`）原有的上下线记录不动。
8. **更多页入口**放在"路由器"分组里"日志"下面、"路由器插件"上面，只在插件可用时显示。页面搜索目录（`catalog.ts`）也加一条；没装插件时从搜索进去看到的是 `AgentGate` 的安装提示。
9. **演示数据**加一台会"闪断"的设备：打印机 `HP-LaserJet` 每天 19:10 起 11 分钟里下线又上线 3 次（6 条事件，间隔都在 10 分钟内），演示和截图里能看到合并行。只加事件，不改演示的流量模型（每次断开不到 2 分钟，对流量没有可见影响）。插件 1.2.0 的新事件类型由 F、G 的计划给演示加。
10. `AgentEvent` 加可选字段 `severe?: boolean`，`parseEvents` 只在插件给出 `severe` 时填（G 的 ubus 输出拆成 `value` 和 `severe`）。

## 1. 文件结构

| 文件 | 职责 |
| --- | --- |
| `src/api/services/agent.ts`（改） | `AgentEvent.severe`、`parseEvents` 解析 `severe` |
| `src/api/services/timeline.ts`（新） | `getTimeline`：分页读事件、可选读断网记录 |
| `src/hooks/agent-queries.ts`（改） | `useTimeline`、`useRefreshTimeline` |
| `src/features/timeline/model.ts`（新） | 纯函数：分组、`toItems`、`filterItems`、`buildRows`、`dayRange`、`recentRange` |
| `src/features/timeline/text.ts`（新） | 纯函数：行和单条事件的文字、时间、图标和色调、日期标题 |
| `src/features/timeline/TimelineSection.tsx`（新） | 列表分区（可展开的合并行）、`TIMELINE_PAGE`、`useToneColor` |
| `src/features/timeline/RecentActivityCard.tsx`（新） | 概览页"最近动态"卡片 |
| `src/features/timeline/DeviceTimelineSection.tsx`（新） | 设备详情"最近动态"分区 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx`（新） | 时间线页 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/more/index.tsx`（改） | 更多页入口 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx`（改） | 放卡片 |
| `src/features/devices/DeviceDetail.tsx`（改） | 放设备分区 |
| `src/features/navigation/catalog.ts`（改） | 搜索目录 |
| `src/api/connection/demo/agent.ts`（改） | 演示打印机闪断事件 |
| `src/i18n/locales/{en,zh-CN}/timeline.json`（新）、`src/i18n/resources.ts`（改） | 文字 |
| 测试 | `src/api/services/agent.test.ts`（改）、`src/api/services/timeline.test.ts`、`src/features/timeline/model.test.ts`、`src/features/timeline/text.test.ts`、`src/features/timeline/timeline-screen.test.tsx`、`src/features/timeline/entries.test.tsx`、`src/api/connection/demo/timeline.contract.test.ts` |

---

### Task 1: `parseEvents` 读出 `severe`

**Files:**
- Modify: `src/api/services/agent.ts:158-163`（`AgentEvent`）、`src/api/services/agent.ts:292-304`（`parseEvents`）
- Test: `src/api/services/agent.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: `AgentEvent` 多一个可选字段 `severe?: boolean`；`parseEvents(raw)` 在原始数据有 `severe` 时给出 `true/false`，没有时为 `undefined`。

- [ ] **Step 1: 写失败的测试**

在 `src/api/services/agent.test.ts` 顶部的 import 列表里加 `parseEvents`（按字母序放在 `parseDevices` 后）：

```ts
  parseDevices,
  parseEvents,
  parseHistory,
```

在 `describe('parsing odd responses', () => { … })` 里最后一个 `it` 之后加：

```ts
  it('reads event values and the optional severity flag (plugin 1.2.0 anomalies)', () => {
    expect(
      parseEvents({
        count: 3,
        events: [
          { ts: 30, type: 'traffic_spike', mac: 'aa:bb:cc:00:11:22', value: 900, severe: true },
          { ts: 20, type: 'upload_high', mac: 'AA:BB:CC:00:11:22', value: 5, severe: false },
          { ts: 10, type: 'device_online', mac: 'AA:BB:CC:00:11:22' },
        ],
      }).events,
    ).toEqual([
      { ts: 30, type: 'traffic_spike', mac: 'AA:BB:CC:00:11:22', value: 900, severe: true },
      { ts: 20, type: 'upload_high', mac: 'AA:BB:CC:00:11:22', value: 5, severe: false },
      { ts: 10, type: 'device_online', mac: 'AA:BB:CC:00:11:22' },
    ]);
    expect(parseEvents({ events: [{ ts: 1, type: 'conns_high', value: 200, severe: 1 }] }).events[0].severe).toBe(true);
  });
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/api/services/agent.test.ts -t "severity"`
Expected: FAIL，`toEqual` 报第一条少了 `severe: true`。

- [ ] **Step 3: 实现**

`src/api/services/agent.ts` 里把 `AgentEvent` 改成：

```ts
export interface AgentEvent {
  ts: number;
  type: AgentEventType | string;
  mac?: string;
  value?: number;
  /** Anomaly events (plugin 1.2.0): the high-severity threshold was crossed. Absent on other types. */
  severe?: boolean;
}
```

`parseEvents` 里的映射改成：

```ts
export function parseEvents(raw: unknown): { count: number; events: AgentEvent[] } {
  const r = obj(raw);
  const events = list(r.events).map((e) => {
    const x = obj(e);
    return {
      ts: num(x.ts),
      type: str(x.type, 'unknown'),
      mac: x.mac === undefined ? undefined : mac(x.mac),
      value: x.value === undefined ? undefined : num(x.value),
      severe: x.severe === undefined ? undefined : bool(x.severe),
    };
  });
  return { count: num(r.count, events.length), events };
}
```

（`bool` 已经从 `./agent-parse` 导入。）

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/api/services/agent.test.ts src/api/services/traffic-report.test.ts src/features/diagnostics`
Expected: PASS（老的事件消费者不受影响）。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/agent.ts src/api/services/agent.test.ts
git commit -m "feat(agent): parse the optional severe flag of plugin events"
```

---

### Task 2: 时间线模型（纯函数）

**Files:**
- Create: `src/features/timeline/model.ts`
- Test: `src/features/timeline/model.test.ts`

**Interfaces:**
- Consumes: `AgentEvent`（`@/api/services/agent`，含 Task 1 的 `severe`）、`Outage` / `OutageCause`（`@/api/services/agent-diag`）
- Produces:
  - `type TimelineGroup = 'presence' | 'wifi' | 'wan' | 'limits' | 'anomaly' | 'system'`
  - `const TIMELINE_GROUPS: readonly TimelineGroup[]`
  - `type TimelineType`：`'device_new' | 'device_online' | 'device_offline' | 'wifi_connect' | 'wifi_disconnect' | 'wan_down' | 'wan_up' | 'outage' | 'wan_address' | 'quota_warn' | 'quota_exceeded' | 'quota_reset' | 'traffic_spike' | 'upload_high' | 'conns_high' | 'daemon_start' | 'time_jump' | 'commit_failed' | 'data_recovered'`
  - `groupOf(type: string): TimelineGroup | null`
  - `interface TimelineItem { ts: number; type: TimelineType; group: TimelineGroup; mac?: string; value?: number; severe?: boolean; cause?: OutageCause; ongoing?: boolean }`
  - `toItems(events: readonly AgentEvent[], outages?: readonly Outage[]): TimelineItem[]`（新到旧）
  - `interface TimelineFilter { group?: TimelineGroup; mac?: string }`、`filterItems(items, f): TimelineItem[]`
  - `interface TimelineRow { key: string; group: TimelineGroup; mac?: string; ts: number; first: number; types: TimelineType[]; items: TimelineItem[]; severe: boolean }`
  - `const MERGE_GAP = 600`、`buildRows(items: readonly TimelineItem[], gap?: number): TimelineRow[]`
  - `dayRange(offset: number, now: Date): { start: number; end: number }`
  - `recentRange(nowMs?: number): { start: number; end: number }`

- [ ] **Step 1: 写失败的测试**

`src/features/timeline/model.test.ts`：

```ts
import type { AgentEvent } from '@/api/services/agent';
import type { Outage } from '@/api/services/agent-diag';

import { buildRows, dayRange, filterItems, groupOf, MERGE_GAP, recentRange, toItems } from './model';

const A = 'AA:BB:CC:00:00:01';
const B = 'AA:BB:CC:00:00:02';
const ev = (ts: number, type: string, mac?: string, extra: Partial<AgentEvent> = {}): AgentEvent => ({
  ts,
  type,
  mac,
  ...extra,
});
const outage = (start: number, end: number, cause: Outage['cause']): Outage => ({
  start,
  end,
  duration: end - start,
  cause,
  ongoing: false,
});

describe('groupOf', () => {
  it('puts every shown type in its group, including the plugin 1.2.0 types', () => {
    expect(groupOf('device_new')).toBe('presence');
    expect(groupOf('device_offline')).toBe('presence');
    expect(groupOf('wifi_connect')).toBe('wifi');
    expect(groupOf('wan_up')).toBe('wan');
    expect(groupOf('wan_address')).toBe('wan');
    expect(groupOf('quota_exceeded')).toBe('limits');
    expect(groupOf('traffic_spike')).toBe('anomaly');
    expect(groupOf('upload_high')).toBe('anomaly');
    expect(groupOf('conns_high')).toBe('anomaly');
    expect(groupOf('time_jump')).toBe('system');
  });

  it('hides the debugging type and anything unknown', () => {
    expect(groupOf('limit_applied')).toBeNull();
    expect(groupOf('unknown')).toBeNull();
    expect(groupOf('toString')).toBeNull();
  });
});

describe('toItems', () => {
  it('drops hidden types and keeps values and severity, newest first', () => {
    expect(
      toItems([
        ev(100, 'device_online', A),
        ev(300, 'traffic_spike', A, { value: 9e8, severe: true }),
        ev(200, 'limit_applied'),
        ev(250, 'something_new'),
      ]),
    ).toEqual([
      { ts: 300, type: 'traffic_spike', group: 'anomaly', mac: A, value: 9e8, severe: true },
      { ts: 100, type: 'device_online', group: 'presence', mac: A },
    ]);
  });

  it('turns outages into items and folds the WAN events of a line drop into them', () => {
    expect(
      toItems(
        [ev(1000, 'wan_down'), ev(1025, 'wan_up'), ev(5000, 'wan_down'), ev(5600, 'wan_up')],
        [outage(990, 1030, 'redial'), outage(3000, 3100, 'upstream')],
      ),
    ).toEqual([
      { ts: 5600, type: 'wan_up', group: 'wan' },
      { ts: 5000, type: 'wan_down', group: 'wan' },
      { ts: 3000, type: 'outage', group: 'wan', value: 100, cause: 'upstream', ongoing: false },
      { ts: 990, type: 'outage', group: 'wan', value: 40, cause: 'redial', ongoing: false },
    ]);
  });

  it('ignores a plugin event that happens to be called outage', () => {
    expect(toItems([ev(5, 'outage')])).toEqual([]);
  });
});

describe('filterItems', () => {
  it('filters by group and by device', () => {
    const items = toItems([
      ev(3, 'device_online', A),
      ev(2, 'wifi_connect', A, { value: 5180 }),
      ev(1, 'device_online', B),
      ev(0, 'daemon_start'),
    ]);
    expect(filterItems(items, { group: 'presence' }).map((i) => i.ts)).toEqual([3, 1]);
    expect(filterItems(items, { mac: A }).map((i) => i.ts)).toEqual([3, 2]);
    expect(filterItems(items, {})).toHaveLength(4);
  });
});

describe('buildRows', () => {
  const rows = (events: AgentEvent[], outages: Outage[] = []) => buildRows(toItems(events, outages));

  it("merges one device's flapping within a group while each gap stays within 10 minutes", () => {
    const r = rows([
      ev(10_000 + 2 * MERGE_GAP, 'device_online', A),
      ev(10_000 + MERGE_GAP, 'device_offline', A),
      ev(10_000, 'device_online', A),
      // 601 s before the previous one: a row of its own.
      ev(10_000 - MERGE_GAP - 1, 'device_offline', A),
    ]);
    expect(r.map((x) => [x.ts, x.first, x.items.length, x.types])).toEqual([
      [10_000 + 2 * MERGE_GAP, 10_000, 3, ['device_online', 'device_offline']],
      [10_000 - MERGE_GAP - 1, 10_000 - MERGE_GAP - 1, 1, ['device_offline']],
    ]);
  });

  it('keeps devices and groups apart, even when their events interleave', () => {
    const r = rows([
      ev(500, 'device_offline', A),
      ev(450, 'device_offline', B),
      ev(400, 'wifi_disconnect', A, { value: 2412 }),
      ev(300, 'device_online', A),
      ev(200, 'device_online', B),
    ]);
    expect(r.map((x) => [x.mac, x.group, x.items.map((i) => i.ts)])).toEqual([
      [A, 'presence', [500, 300]],
      [B, 'presence', [450, 200]],
      [A, 'wifi', [400]],
    ]);
  });

  it('never merges outages, and an outage ends the WAN run around it', () => {
    const r = rows([ev(2000, 'wan_up'), ev(1900, 'wan_down'), ev(1500, 'wan_up')], [outage(1700, 1750, 'upstream')]);
    expect(r.map((x) => [x.types, x.items.length])).toEqual([
      [['wan_down', 'wan_up'], 2],
      [['outage'], 1],
      [['wan_up'], 1],
    ]);
  });

  it('marks a row severe when any of its events is', () => {
    const r = rows([
      ev(200, 'traffic_spike', A, { value: 1, severe: false }),
      ev(100, 'upload_high', A, { value: 2, severe: true }),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severe: true, types: ['traffic_spike', 'upload_high'] });
  });

  it('gives every row a distinct key', () => {
    const r = rows(
      [ev(900, 'device_online', A), ev(900, 'device_online', B), ev(100, 'device_online', A)],
      [outage(900, 950, 'upstream')],
    );
    expect(r).toHaveLength(4);
    expect(new Set(r.map((x) => x.key)).size).toBe(4);
  });
});

describe('dayRange (calendar days in the phone time zone; jest runs in Asia/Shanghai)', () => {
  const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min);
  const sec = (d: Date) => d.getTime() / 1000;

  it('gives today from midnight to the next midnight', () => {
    expect(dayRange(0, at(2026, 11, 30, 15, 42))).toEqual({ start: sec(at(2026, 11, 30)), end: sec(at(2026, 11, 31)) });
  });

  it('counts back over month and year ends by the calendar', () => {
    expect(dayRange(1, at(2027, 0, 1, 0, 5))).toEqual({ start: sec(at(2026, 11, 31)), end: sec(at(2027, 0, 1)) });
    expect(dayRange(31, at(2027, 2, 1, 12))).toEqual({ start: sec(at(2027, 0, 29)), end: sec(at(2027, 0, 30)) });
    expect(dayRange(1, at(2026, 11, 30)).start).toBe(Date.UTC(2026, 11, 28, 16) / 1000);
  });
});

describe('recentRange', () => {
  it('ends at the next full minute and reaches 7 days back', () => {
    expect(recentRange(1_800_000_030_000)).toEqual({ start: 1_800_000_060 - 7 * 86_400, end: 1_800_000_060 });
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline/model.test.ts`
Expected: FAIL，`Cannot find module './model'`。

- [ ] **Step 3: 实现**

`src/features/timeline/model.ts`：

```ts
import type { AgentEvent } from '@/api/services/agent';
import type { Outage, OutageCause } from '@/api/services/agent-diag';

/**
 * The unified timeline (design E): the plugin's events and outage log as rows, merged where one device
 * keeps flapping. Pure functions; the screens read the data through services/timeline.
 */

export type TimelineGroup = 'presence' | 'wifi' | 'wan' | 'limits' | 'anomaly' | 'system';
export const TIMELINE_GROUPS: readonly TimelineGroup[] = ['presence', 'wifi', 'wan', 'limits', 'anomaly', 'system'];

/**
 * Every type the timeline shows, in the order a merged row names them, and its group. `outage` stands for a
 * row of the outage log. `wan_address` (plugin 1.2.0, design F) and the three anomaly types (design G) are
 * listed already: older plugins simply never send them. `limit_applied` is for debugging and stays hidden;
 * unknown types are dropped.
 */
const TYPES = {
  device_new: 'presence',
  device_online: 'presence',
  device_offline: 'presence',
  wifi_connect: 'wifi',
  wifi_disconnect: 'wifi',
  wan_down: 'wan',
  wan_up: 'wan',
  outage: 'wan',
  wan_address: 'wan',
  quota_warn: 'limits',
  quota_exceeded: 'limits',
  quota_reset: 'limits',
  traffic_spike: 'anomaly',
  upload_high: 'anomaly',
  conns_high: 'anomaly',
  daemon_start: 'system',
  time_jump: 'system',
  commit_failed: 'system',
  data_recovered: 'system',
} as const satisfies Record<string, TimelineGroup>;

export type TimelineType = keyof typeof TYPES;
const ORDER = Object.keys(TYPES) as TimelineType[];

export function groupOf(type: string): TimelineGroup | null {
  return Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type as TimelineType] : null;
}

export interface TimelineItem {
  ts: number;
  type: TimelineType;
  group: TimelineGroup;
  mac?: string;
  /** The event's value as the plugin reports it (MHz, bytes, a reason code …); outages: their length in seconds. */
  value?: number;
  severe?: boolean;
  /** Outages only. */
  cause?: OutageCause;
  ongoing?: boolean;
}

/** wan_down / wan_up this close (seconds) to an outage that dropped the line are shown by the outage's row. */
const OUTAGE_SLACK = 60;

/** Events and outages as timeline items, newest first. */
export function toItems(events: readonly AgentEvent[], outages: readonly Outage[] = []): TimelineItem[] {
  const drops = outages.filter((o) => o.cause !== 'upstream');
  const inDrop = (ts: number) => drops.some((o) => ts >= o.start - OUTAGE_SLACK && ts <= o.end + OUTAGE_SLACK);
  const items: TimelineItem[] = [];
  for (const e of events) {
    const group = e.type === 'outage' ? null : groupOf(e.type);
    if (!group) continue;
    if ((e.type === 'wan_down' || e.type === 'wan_up') && !e.mac && inDrop(e.ts)) continue;
    items.push({ ts: e.ts, type: e.type as TimelineType, group, mac: e.mac, value: e.value, severe: e.severe });
  }
  for (const o of outages) {
    items.push({ ts: o.start, type: 'outage', group: 'wan', value: o.duration, cause: o.cause, ongoing: o.ongoing });
  }
  return items.sort((a, b) => b.ts - a.ts);
}

export interface TimelineFilter {
  group?: TimelineGroup;
  mac?: string;
}

export const filterItems = (items: readonly TimelineItem[], f: TimelineFilter): TimelineItem[] =>
  items.filter((i) => (!f.group || i.group === f.group) && (!f.mac || i.mac === f.mac));

export interface TimelineRow {
  key: string;
  group: TimelineGroup;
  mac?: string;
  /** Newest and oldest event of the row (the same for a single event). */
  ts: number;
  first: number;
  /** The distinct types in the row, in display order. */
  types: TimelineType[];
  /** Newest first. */
  items: TimelineItem[];
  severe: boolean;
}

/** Events of one device and group this close together (seconds, each to the next) share a row. */
export const MERGE_GAP = 600;

/** Rows from items sorted newest first (toItems): runs of one device and group merged, outages alone. */
export function buildRows(items: readonly TimelineItem[], gap = MERGE_GAP): TimelineRow[] {
  const rows: TimelineRow[] = [];
  // The row each (group, device) is currently extending.
  const open = new Map<string, TimelineRow>();
  for (const item of items) {
    const scope = `${item.group}|${item.mac ?? ''}`;
    const row = item.type === 'outage' ? undefined : open.get(scope);
    if (row && row.first - item.ts <= gap) {
      row.items.push(item);
      row.first = item.ts;
      row.severe = row.severe || !!item.severe;
      const seen = new Set<TimelineType>([...row.types, item.type]);
      row.types = ORDER.filter((t) => seen.has(t));
      continue;
    }
    const fresh: TimelineRow = {
      key: `${scope}|${item.ts}|${item.type}`,
      group: item.group,
      mac: item.mac,
      ts: item.ts,
      first: item.ts,
      types: [item.type],
      items: [item],
      severe: !!item.severe,
    };
    rows.push(fresh);
    // An outage stands alone and ends the WAN run it interrupts.
    if (item.type === 'outage') open.delete(scope);
    else open.set(scope, fresh);
  }
  return rows;
}

/**
 * The local calendar day `offset` days before the one holding `now`, [midnight, next midnight) in epoch
 * seconds. Built from the calendar (Date fields), not by subtracting 24 h, so days across a DST change
 * come out right too.
 */
export function dayRange(offset: number, now: Date): { start: number; end: number } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate() - offset;
  return {
    start: Math.floor(new Date(y, m, d).getTime() / 1000),
    end: Math.floor(new Date(y, m, d + 1).getTime() / 1000),
  };
}

/** The last 7 days up to the next full minute (one query key per minute): the overview card, a device's rows. */
export function recentRange(nowMs = Date.now()): { start: number; end: number } {
  const end = Math.floor(nowMs / 60_000) * 60 + 60;
  return { start: end - 7 * 86_400, end };
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline/model.test.ts`
Expected: PASS（14 个用例）。

- [ ] **Step 5: 提交**

```bash
git add src/features/timeline/model.ts src/features/timeline/model.test.ts
git commit -m "feat(timeline): grouping, outage folding, merging and day ranges"
```

---

### Task 3: 读取服务和 hooks

**Files:**
- Create: `src/api/services/timeline.ts`
- Modify: `src/hooks/agent-queries.ts`
- Test: `src/api/services/timeline.test.ts`

**Interfaces:**
- Consumes: `agentEvents(conn, EventsQuery)`、`AgentEvent`（`./agent`）；`agentOutages(conn, {start, end})`、`Outage`（`./agent-diag`）
- Produces:
  - `interface TimelineQuery { start: number; end: number; mac?: string; outages?: boolean; max?: number }`
  - `interface TimelineData { events: AgentEvent[]; outages: Outage[]; truncated: boolean }`
  - `const TIMELINE_MAX = 3000`
  - `getTimeline(conn: RouterConnection, q: TimelineQuery): Promise<TimelineData>`
  - hooks：`useTimeline(q: TimelineQuery | null)`（查询键 `[routerId, 'agent', 'timeline', q]`）、`useRefreshTimeline(): () => Promise<void>`

- [ ] **Step 1: 写失败的测试**

`src/api/services/timeline.test.ts`：

```ts
import { FixtureConnection, ok } from '../../../test/fixture-connection';
import type { UbusCall } from '../ubus/types';
import { getTimeline } from './timeline';

const MAC = 'AA:BB:CC:00:00:01';

/** A plugin holding `total` events (one a second, counting down from 10_000), served in pages like routelinkd. */
function plugin(total: number) {
  const all = Array.from({ length: total }, (_, i) => ({ ts: 10_000 - i, type: 'device_online', mac: MAC }));
  return new FixtureConnection()
    .override('routelink.events', (call: UbusCall) => {
      const p = (call.params ?? {}) as { limit?: number; offset?: number };
      const limit = p.limit ?? 200;
      const offset = p.offset ?? 0;
      return ok({ count: total, events: all.slice(offset, offset + limit) });
    })
    .override(
      'routelink.outages',
      ok({
        count: 2,
        total_sec: 200,
        availability: null,
        outages: [
          { start: 9_000, end: 9_100, duration: 100, cause: 'redial' },
          // Began before the range: it belongs to the day before.
          { start: 100, end: 1_200, duration: 1_100, cause: 'upstream' },
        ],
      }),
    );
}

const eventCalls = (conn: FixtureConnection) => conn.calls.filter((c) => c.object === 'routelink' && c.method === 'events');

it('reads every page of the range, never with a type filter', async () => {
  const conn = plugin(2500);
  const r = await getTimeline(conn, { start: 1_000, end: 20_000 });
  expect(r.events).toHaveLength(2500);
  expect(r.truncated).toBe(false);
  expect(eventCalls(conn).map((c) => [c.params?.offset, c.params?.limit])).toEqual([
    [undefined, 1000],
    [1000, 1000],
    [2000, 1000],
  ]);
  expect(eventCalls(conn).every((c) => c.params?.types === undefined)).toBe(true);
  // Not asked for.
  expect(r.outages).toEqual([]);
  expect(conn.calls.some((c) => c.method === 'outages')).toBe(false);
});

it('stops at max and says the oldest are missing', async () => {
  const r = await getTimeline(plugin(2500), { start: 1_000, end: 20_000, max: 1200 });
  expect(r.events).toHaveLength(1200);
  expect(r.events[r.events.length - 1].ts).toBe(10_000 - 1199);
  expect(r.truncated).toBe(true);
});

it('adds the outages that start in the range, but never for one device', async () => {
  const conn = plugin(3);
  const r = await getTimeline(conn, { start: 1_000, end: 20_000, outages: true });
  expect(r.outages.map((o) => [o.start, o.cause])).toEqual([[9_000, 'redial']]);
  const one = await getTimeline(conn, { start: 1_000, end: 20_000, outages: true, mac: MAC });
  expect(one.outages).toEqual([]);
  expect(conn.calls.filter((c) => c.method === 'outages')).toHaveLength(1);
  expect(eventCalls(conn).at(-1)!.params).toMatchObject({ mac: MAC });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/api/services/timeline.test.ts`
Expected: FAIL，`Cannot find module './timeline'`。

- [ ] **Step 3: 实现服务**

`src/api/services/timeline.ts`：

```ts
import type { RouterConnection } from '../connection/types';
import { agentEvents, type AgentEvent } from './agent';
import { agentOutages, type Outage } from './agent-diag';

/** Raw data of the unified timeline (design E): the plugin's events and outage log for a range. */

export interface TimelineQuery {
  start: number;
  end: number;
  /** One device's events (filtered by the plugin). Outages belong to no device and are left out then. */
  mac?: string;
  /** Also read the outage log (plugins with the latency module). */
  outages?: boolean;
  /** At most this many events, newest first. */
  max?: number;
}

export interface TimelineData {
  /** Newest first, every type: unknown names in `types` would fail the whole call on older plugins. */
  events: AgentEvent[];
  /** Outages that start inside the range. */
  outages: Outage[];
  /** The range holds more events than `max`: the oldest are missing. */
  truncated: boolean;
}

/** Events per call: the plugin's own limit (MAX_EVENTS_OUT in routelinkd). */
const PAGE = 1000;
export const TIMELINE_MAX = 3000;

async function readEvents(conn: RouterConnection, q: TimelineQuery, max: number) {
  const events: AgentEvent[] = [];
  let count = 0;
  for (let offset = 0; offset < max; offset += PAGE) {
    const limit = Math.min(PAGE, max - offset);
    const page = await agentEvents(conn, { start: q.start, end: q.end, mac: q.mac, limit, offset });
    count = page.count;
    events.push(...page.events);
    if (events.length >= page.count || page.events.length < limit) break;
  }
  return { events, truncated: count > events.length };
}

export async function getTimeline(conn: RouterConnection, q: TimelineQuery): Promise<TimelineData> {
  const [ev, outages] = await Promise.all([
    readEvents(conn, q, q.max ?? TIMELINE_MAX),
    q.outages && !q.mac
      ? agentOutages(conn, { start: q.start, end: q.end }).then((log) =>
          log.outages.filter((o) => o.start >= q.start && o.start < q.end),
        )
      : Promise.resolve([]),
  ]);
  return { events: ev.events, outages, truncated: ev.truncated };
}
```

- [ ] **Step 4: 加 hooks**

`src/hooks/agent-queries.ts`：import 里加

```ts
import { getTimeline, type TimelineQuery } from '@/api/services/timeline';
```

（放在 `from '@/api/services/agent'` 那组之后、`useActiveRouter` 之前。）在 `useAgentEvents` 定义之后加：

```ts
/** The unified timeline: a day (or the last week) of events and outages. */
export const useTimeline = (q: TimelineQuery | null) =>
  useRouterQuery([AGENT_KEY, 'timeline', q], (c) => getTimeline(c, q!), { enabled: !!q, staleTime: 30_000 });

/** Pull to refresh on the timeline: every cached day and range is read again. */
export function useRefreshTimeline(): () => Promise<void> {
  const client = useQueryClient();
  const { router } = useActiveRouter();
  return useCallback(
    () => client.invalidateQueries({ queryKey: [router?.id ?? 'none', AGENT_KEY, 'timeline'] }),
    [client, router?.id],
  );
}
```

（`useQueryClient`、`useCallback`、`useActiveRouter` 文件里已经导入。）

- [ ] **Step 5: 运行，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/api/services/timeline.test.ts`
Expected: PASS（3 个用例）。

Run: `npm run typecheck`
Expected: 无错误。

- [ ] **Step 6: 提交**

```bash
git add src/api/services/timeline.ts src/api/services/timeline.test.ts src/hooks/agent-queries.ts
git commit -m "feat(timeline): read a range of plugin events and outages"
```

---

### Task 4: 演示路由器的闪断设备 + 契约测试

**Files:**
- Modify: `src/api/connection/demo/agent.ts`（`eventList`，约 368-391 行）
- Test: `src/api/connection/demo/timeline.contract.test.ts`（新）

**Interfaces:**
- Consumes: `getTimeline`（Task 3）；`buildRows`、`toItems`、`dayRange`（Task 2）；`DemoConnection`（`./connection`，构造参数 `(seed, clock, cgiLatencyMs)`，`conn.state.devices[].hostname/.mac`）
- Produces: 演示插件每天本地 19:10 起给 `HP-LaserJet` 产生 6 条事件：下线 +0 s、上线 +90 s、下线 +300 s、上线 +380 s、下线 +600 s、上线 +660 s。

- [ ] **Step 1: 写失败的测试**

`src/api/connection/demo/timeline.contract.test.ts`：

```ts
/**
 * Contract for the unified timeline (design E): the demo plugin's events and outages fill the timeline's
 * groups, and the printer's evening dropouts come out as one merged row.
 */
import { buildRows, dayRange, toItems } from '../../../features/timeline/model';
import { getTimeline } from '../../services/timeline';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const now = NOW / 1000;
const demo = () => new DemoConnection(2026, () => NOW, 0);
const printerOf = (conn: DemoConnection) => conn.state.devices.find((d) => d.hostname === 'HP-LaserJet')!;

describe('demo plugin: timeline', () => {
  it('has presence, Wi-Fi and WAN rows over a week', async () => {
    const t = await getTimeline(demo(), { start: now - 7 * 86_400, end: now, outages: true });
    expect(t.truncated).toBe(false);
    expect(t.outages.length).toBeGreaterThan(0);
    const groups = new Set(buildRows(toItems(t.events, t.outages)).map((r) => r.group));
    expect([...groups]).toEqual(expect.arrayContaining(['presence', 'wifi', 'wan']));
  });

  it("merges the printer's evening dropouts into one row", async () => {
    const conn = demo();
    const { start, end } = dayRange(1, new Date(NOW));
    const t = await getTimeline(conn, { start, end, outages: true });
    const row = buildRows(toItems(t.events, t.outages)).find(
      (r) => r.mac === printerOf(conn).mac && r.group === 'presence',
    )!;
    expect(row.items).toHaveLength(6);
    expect(row.types).toEqual(['device_online', 'device_offline']);
    expect(new Date(row.first * 1000).getHours()).toBe(19);
    expect(row.ts - row.first).toBe(660);
  });

  it("serves one device's events with the mac filter and no outages", async () => {
    const conn = demo();
    const mac = printerOf(conn).mac;
    const t = await getTimeline(conn, { start: now - 3 * 86_400, end: now, mac, outages: true });
    expect(t.events.length).toBeGreaterThanOrEqual(12);
    expect(t.events.every((e) => e.mac === mac)).toBe(true);
    expect(t.outages).toEqual([]);
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/api/connection/demo/timeline.contract.test.ts`
Expected: 第 1 条 PASS；第 2 条 FAIL（`Cannot read properties of undefined (reading 'items')`）；第 3 条 FAIL（`toBeGreaterThanOrEqual(12)` 收到 0）。

- [ ] **Step 3: 实现**

`src/api/connection/demo/agent.ts` 里，在 `function eventList(` 上方加：

```ts
/**
 * The printer drops off the network for a minute or so three times each evening, a few minutes apart: the
 * timeline shows it as one merged row. Too short to matter for the traffic model, which ignores it.
 */
const FLAPPER = 'HP-LaserJet';
const FLAP_AT = 19 * HOUR + 10 * MINUTE;
const FLAPS: readonly (readonly [off: number, on: number])[] = [
  [0, 90],
  [300, 380],
  [600, 660],
];
```

在 `eventList` 的 `ctx.state.devices.forEach((d, i) => { … })` 里、`if (!d.online) out.push(…)` 那行之前加：

```ts
    if (d.hostname === FLAPPER) {
      for (let day = localDay(from) - 1; day <= localDay(to); day++) {
        const at = day * DAY - TZ_OFFSET + FLAP_AT;
        for (const [off, on] of FLAPS) {
          out.push({ ts: at + off, type: 'device_offline', mac: d.mac });
          out.push({ ts: at + on, type: 'device_online', mac: d.mac });
        }
      }
    }
```

（`HOUR`、`MINUTE`、`DAY`、`TZ_OFFSET`、`localDay` 已从 `./presence` 导入；函数末尾已有的 `filter((e) => e.ts >= from && e.ts < to)` 会去掉范围外和将来的事件。）

- [ ] **Step 4: 运行，确认通过，且其他演示测试不受影响**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/api/connection/demo src/api/services/traffic-report.test.ts src/features/wifi-tools src/features/traffic`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/api/connection/demo/agent.ts src/api/connection/demo/timeline.contract.test.ts
git commit -m "feat(demo): evening printer dropouts for the timeline; contract test"
```

---

### Task 5: 文字（i18n 命名空间 `timeline`）和行的文字函数

**Files:**
- Create: `src/i18n/locales/en/timeline.json`、`src/i18n/locales/zh-CN/timeline.json`
- Modify: `src/i18n/resources.ts`
- Create: `src/features/timeline/text.ts`
- Test: `src/features/timeline/text.test.ts`

**Interfaces:**
- Consumes: `TimelineItem`、`TimelineRow`、`TimelineGroup`（Task 2）；`bandOfFreq`（`@/api/services/clients`，返回 `'2.4G' | '5G' | '6G'`）；`formatClock`、`formatDay`、`formatDayTime`（`@/utils/dates`）；`formatBytes`、`formatDuration`、`Lang`（`@/utils/format`）；`AppT`（`@/i18n`）
- Produces:
  - `type Tone = 'accent' | 'muted' | 'warning' | 'danger'`
  - `describeItem(t: AppT, item: TimelineItem, lang: Lang): string`
  - `describeRow(t: AppT, row: TimelineRow, lang: Lang): string`
  - `rowTime(row: TimelineRow, lang: Lang, withDay?: boolean): string`
  - `dayLabel(t: AppT, start: number, offset: number, lang: Lang): string`
  - `rowLook(row: TimelineRow): { icon: IconName; tone: Tone }`
  - i18n 键（两种语言相同）：`timeline:title`、`timeline:group.{all,presence,wifi,wan,limits,anomaly,system}`、`timeline:filter.{group,device,allDevices}`、`timeline:day.{today,yesterday,earlier,later}`、`timeline:empty`、`timeline:truncated`（`{{n}}`）、`timeline:showMore`（`{{n}}`）、`timeline:type.<TimelineType>`、`timeline:detail.*`、`timeline:merged`（`{{labels}}`、`{{n}}`）、`timeline:severe`、`timeline:card.{title,empty}`、`timeline:device.{title,all,empty}`

- [ ] **Step 1: 写失败的测试**

`src/features/timeline/text.test.ts`：

```ts
import { i18n, initI18n, type AppT } from '@/i18n';

import { buildRows, toItems, type TimelineItem } from './model';
import { dayLabel, describeItem, describeRow, rowLook, rowTime } from './text';

const t = () => i18n.t as unknown as AppT;
const sec = (d: Date) => d.getTime() / 1000;
const A = 'AA:BB:CC:00:00:01';
const item = (type: TimelineItem['type'], extra: Partial<TimelineItem> = {}): TimelineItem => ({
  ts: 1000,
  type,
  group: 'presence',
  ...extra,
});

beforeAll(() => initI18n('en'));
afterEach(() => i18n.changeLanguage('en'));

describe('describeItem', () => {
  it('names the event and its value', () => {
    expect(describeItem(t(), item('device_online'), 'en')).toBe('Online');
    expect(describeItem(t(), item('wifi_connect', { value: 5180 }), 'en')).toBe('Joined Wi-Fi · 5 GHz');
    expect(describeItem(t(), item('wifi_disconnect', { value: 2412 }), 'en')).toBe('Left Wi-Fi · 2.4 GHz');
    expect(describeItem(t(), item('quota_exceeded', { value: 1024 ** 3 }), 'en')).toBe('Quota used up · 1.0 GB');
    expect(describeItem(t(), item('traffic_spike', { value: 1_288_490_189 }), 'en')).toBe(
      'Traffic spike: 1.2 GB in 15 minutes',
    );
    expect(describeItem(t(), item('upload_high', { value: 50 * 1024 ** 2 }), 'en')).toBe(
      'Heavy upload: 50.0 MB in an hour',
    );
    expect(describeItem(t(), item('conns_high', { value: 180 }), 'en')).toBe('180 connections at once');
  });

  it('describes outages with cause and length', () => {
    expect(describeItem(t(), item('outage', { value: 125, cause: 'redial' }), 'en')).toBe('Reconnect · 2m 5s');
    expect(describeItem(t(), item('outage', { value: 30, cause: 'upstream', ongoing: true }), 'en')).toBe(
      'Upstream unreachable · ongoing',
    );
  });

  it('tells the two kinds of WAN address change apart', () => {
    expect(describeItem(t(), item('wan_address', { value: 1 }), 'en')).toBe('New address after reconnecting');
    expect(describeItem(t(), item('wan_address', { value: 2 }), 'en')).toBe('Address changed while connected');
    expect(describeItem(t(), item('wan_address'), 'en')).toBe('WAN address changed');
  });

  it('leaves out values that cannot be right (a clock set back prints as a huge unsigned number)', () => {
    expect(describeItem(t(), item('time_jump', { value: 3600 }), 'en')).toBe('Clock adjusted by 1h');
    // -2048 s printed as u64 (2^64 - 2048 is exactly representable as a double).
    expect(describeItem(t(), item('time_jump', { value: 2 ** 64 - 2048 }), 'en')).toBe('Clock adjusted');
    expect(describeItem(t(), item('wifi_connect'), 'en')).toBe('Joined Wi-Fi');
  });
});

describe('rows', () => {
  const at = (h: number, m: number, s = 0) => sec(new Date(2027, 0, 14, h, m, s));
  const merged = buildRows(
    toItems([
      { ts: at(19, 21), type: 'device_online', mac: A },
      { ts: at(19, 15), type: 'device_offline', mac: A },
      { ts: at(19, 10), type: 'device_offline', mac: A },
    ]),
  )[0];
  const single = buildRows(toItems([{ ts: at(19, 10), type: 'device_offline', mac: A }]))[0];

  it('names the merged types and how many', () => {
    expect(describeRow(t(), merged, 'en')).toBe('Online / Offline ×3');
    expect(describeRow(t(), single, 'en')).toBe('Offline');
  });

  it('says it in Chinese too', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(describeRow(t(), merged, 'zh-CN')).toBe('上线 / 下线 ×3');
  });

  it('gives the time, or the span of a merged row', () => {
    expect(rowTime(single, 'en')).toBe('19:10');
    expect(rowTime(merged, 'en')).toBe('19:10–19:21');
    expect(rowTime(single, 'en', true)).toBe('Jan 14, 19:10');
    expect(rowTime(merged, 'en', true)).toBe('Jan 14, 19:10–19:21');
  });

  it('picks icon and tone from the group and the newest event', () => {
    expect(rowLook(single)).toEqual({ icon: 'devices', tone: 'muted' });
    expect(rowLook(merged)).toEqual({ icon: 'devices', tone: 'accent' });
    const [spike] = buildRows(toItems([{ ts: 1, type: 'traffic_spike', mac: A, value: 1, severe: true }]));
    expect(rowLook(spike)).toEqual({ icon: 'warning', tone: 'danger' });
    const [drop] = buildRows(toItems([], [{ start: 1, end: 9, duration: 8, cause: 'redial', ongoing: false }]));
    expect(rowLook(drop)).toEqual({ icon: 'globe', tone: 'warning' });
  });
});

describe('dayLabel', () => {
  it('says today and yesterday, then the date with its weekday', () => {
    const day = sec(new Date(2027, 0, 12));
    expect(dayLabel(t(), day, 0, 'en')).toBe('Today');
    expect(dayLabel(t(), day, 1, 'en')).toBe('Yesterday');
    expect(dayLabel(t(), day, 3, 'en')).toBe('Tue, Jan 12');
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline/text.test.ts`
Expected: FAIL，`Cannot find module './text'`。

- [ ] **Step 3: 加文字**

`src/i18n/locales/en/timeline.json`：

```json
{
  "title": "Timeline",
  "group": {
    "all": "All",
    "presence": "Online / offline",
    "wifi": "Wi-Fi",
    "wan": "Internet",
    "limits": "Quotas",
    "anomaly": "Unusual traffic",
    "system": "Plugin"
  },
  "filter": {
    "group": "Show",
    "device": "Device",
    "allDevices": "All devices"
  },
  "day": {
    "today": "Today",
    "yesterday": "Yesterday",
    "earlier": "Earlier",
    "later": "Later"
  },
  "empty": "Nothing happened on this day.",
  "truncated": "A busy day: only the latest {{n}} events are shown.",
  "showMore": "Show {{n}} more rows",
  "type": {
    "device_new": "First seen",
    "device_online": "Online",
    "device_offline": "Offline",
    "wifi_connect": "Joined Wi-Fi",
    "wifi_disconnect": "Left Wi-Fi",
    "wan_down": "WAN down",
    "wan_up": "WAN up",
    "outage": "Outage",
    "wan_address": "WAN address changed",
    "quota_warn": "Quota at 80%",
    "quota_exceeded": "Quota used up",
    "quota_reset": "New quota period",
    "traffic_spike": "Traffic spike",
    "upload_high": "Heavy upload",
    "conns_high": "Many connections",
    "daemon_start": "Plugin started",
    "time_jump": "Clock adjusted",
    "commit_failed": "Saving data failed",
    "data_recovered": "Data recovered"
  },
  "detail": {
    "withNote": "{{label}} · {{note}}",
    "outage": "{{cause}} · {{duration}}",
    "outageOngoing": "{{cause}} · ongoing",
    "wanRedial": "New address after reconnecting",
    "wanChanged": "Address changed while connected",
    "spike": "Traffic spike: {{bytes}} in 15 minutes",
    "upload": "Heavy upload: {{bytes}} in an hour",
    "conns": "{{n}} connections at once",
    "timeJump": "Clock adjusted by {{duration}}"
  },
  "merged": "{{labels}} ×{{n}}",
  "severe": "Severe",
  "card": {
    "title": "Recent activity",
    "empty": "Nothing in the last 7 days."
  },
  "device": {
    "title": "Recent activity",
    "all": "Full timeline",
    "empty": "Nothing for this device in the last 7 days."
  }
}
```

`src/i18n/locales/zh-CN/timeline.json`：

```json
{
  "title": "时间线",
  "group": {
    "all": "全部",
    "presence": "上下线",
    "wifi": "Wi-Fi",
    "wan": "外网",
    "limits": "流量配额",
    "anomaly": "流量异常",
    "system": "插件"
  },
  "filter": {
    "group": "类别",
    "device": "设备",
    "allDevices": "全部设备"
  },
  "day": {
    "today": "今天",
    "yesterday": "昨天",
    "earlier": "前一天",
    "later": "后一天"
  },
  "empty": "这一天没有动态。",
  "truncated": "这一天的动态太多，只显示最近的 {{n}} 条。",
  "showMore": "再显示 {{n}} 行",
  "type": {
    "device_new": "首次出现",
    "device_online": "上线",
    "device_offline": "下线",
    "wifi_connect": "连上 Wi-Fi",
    "wifi_disconnect": "断开 Wi-Fi",
    "wan_down": "WAN 断开",
    "wan_up": "WAN 连上",
    "outage": "断网",
    "wan_address": "WAN 地址变化",
    "quota_warn": "流量配额已用 80%",
    "quota_exceeded": "流量配额用完",
    "quota_reset": "流量配额进入新周期",
    "traffic_spike": "流量突增",
    "upload_high": "持续高上行",
    "conns_high": "并发连接偏高",
    "daemon_start": "插件启动",
    "time_jump": "系统时间校正",
    "commit_failed": "数据写入失败",
    "data_recovered": "数据已恢复"
  },
  "detail": {
    "withNote": "{{label}} · {{note}}",
    "outage": "{{cause}} · {{duration}}",
    "outageOngoing": "{{cause}} · 进行中",
    "wanRedial": "重新拨号后换了地址",
    "wanChanged": "运行中更换了地址",
    "spike": "流量突增：15 分钟 {{bytes}}",
    "upload": "持续高上行：1 小时上传 {{bytes}}",
    "conns": "同时 {{n}} 个连接",
    "timeJump": "系统时间校正了 {{duration}}"
  },
  "merged": "{{labels}} ×{{n}}",
  "severe": "高危",
  "card": {
    "title": "最近动态",
    "empty": "最近 7 天没有动态。"
  },
  "device": {
    "title": "最近动态",
    "all": "全部动态",
    "empty": "最近 7 天这台设备没有动态。"
  }
}
```

`src/i18n/resources.ts`：

1. 在 `import enTerminal from './locales/en/terminal.json';` 后加 `import enTimeline from './locales/en/timeline.json';`；在 `import zhTerminal from './locales/zh-CN/terminal.json';` 后加 `import zhTimeline from './locales/zh-CN/timeline.json';`。
2. `namespaces` 数组末尾（`'applock',` 之后）加 `'timeline',`。
3. `resources['zh-CN']` 末尾（`applock: zhApplock,` 之后）加 `timeline: zhTimeline,`；`resources.en` 末尾（`applock: enApplock,` 之后）加 `timeline: enTimeline,`。

- [ ] **Step 4: 实现文字函数**

`src/features/timeline/text.ts`：

```ts
import { bandOfFreq } from '@/api/services/clients';
import type { AppT } from '@/i18n';
import type { IconName } from '@/ui/Icon';
import { formatClock, formatDay, formatDayTime } from '@/utils/dates';
import { formatBytes, formatDuration, type Lang } from '@/utils/format';

import type { TimelineGroup, TimelineItem, TimelineRow } from './model';

export type Tone = 'accent' | 'muted' | 'warning' | 'danger';

/** routelinkd prints event values as unsigned 64-bit: a negative one (clock set back) comes out huge. */
const plausible = (v: number | undefined): v is number => v !== undefined && v > 0 && v < 1e15;
const TEN_YEARS = 10 * 365 * 86_400;
const band = (mhz: number) => bandOfFreq(mhz).replace('G', ' GHz');

/** One event in words: "Joined Wi-Fi · 5 GHz", "Reconnect · 2m 5s". */
export function describeItem(t: AppT, item: TimelineItem, lang: Lang): string {
  const label = t(`timeline:type.${item.type}`);
  const v = item.value;
  switch (item.type) {
    case 'wifi_connect':
    case 'wifi_disconnect':
      return plausible(v) ? t('timeline:detail.withNote', { label, note: band(v) }) : label;
    case 'outage': {
      const cause = t(`diagnostics:latency.cause.${item.cause ?? 'upstream'}`);
      return item.ongoing
        ? t('timeline:detail.outageOngoing', { cause })
        : t('timeline:detail.outage', { cause, duration: formatDuration(v ?? 0, lang) });
    }
    case 'wan_address':
      return v === 1 ? t('timeline:detail.wanRedial') : v === 2 ? t('timeline:detail.wanChanged') : label;
    case 'quota_warn':
    case 'quota_exceeded':
      return plausible(v) ? t('timeline:detail.withNote', { label, note: formatBytes(v) }) : label;
    case 'traffic_spike':
      return plausible(v) ? t('timeline:detail.spike', { bytes: formatBytes(v) }) : label;
    case 'upload_high':
      return plausible(v) ? t('timeline:detail.upload', { bytes: formatBytes(v) }) : label;
    case 'conns_high':
      return plausible(v) ? t('timeline:detail.conns', { n: v }) : label;
    case 'time_jump':
      return plausible(v) && v < TEN_YEARS
        ? t('timeline:detail.timeJump', { duration: formatDuration(v, lang) })
        : label;
    default:
      return label;
  }
}

/** A row in words: its single event, or the merged types and how many ("Online / Offline ×6"). */
export function describeRow(t: AppT, row: TimelineRow, lang: Lang): string {
  if (row.items.length === 1) return describeItem(t, row.items[0], lang);
  const labels = row.types.map((type) => t(`timeline:type.${type}`)).join(' / ');
  return t('timeline:merged', { labels, n: row.items.length });
}

/** "19:10", a merged row's span "19:10–19:21"; with the day for ranges longer than one day. */
export function rowTime(row: TimelineRow, lang: Lang, withDay = false): string {
  const at = (s: number) => (withDay ? formatDayTime(s, lang) : formatClock(s));
  return row.first === row.ts ? at(row.ts) : `${at(row.first)}–${formatClock(row.ts)}`;
}

/** Title of a day page: today, yesterday, else "Tue, Jan 12". */
export function dayLabel(t: AppT, start: number, offset: number, lang: Lang): string {
  if (offset === 0) return t('timeline:day.today');
  if (offset === 1) return t('timeline:day.yesterday');
  return formatDay(start, lang, { weekday: true });
}

const ICONS: Record<TimelineGroup, IconName> = {
  presence: 'devices',
  wifi: 'wifi',
  wan: 'globe',
  limits: 'hourglass',
  anomaly: 'warning',
  system: 'plugin',
};

/** Icon and tone of a row, from its group and its newest event. */
export function rowLook(row: TimelineRow): { icon: IconName; tone: Tone } {
  const newest = row.items[0].type;
  if (row.group === 'anomaly') return { icon: ICONS.anomaly, tone: row.severe ? 'danger' : 'warning' };
  if (newest === 'outage' || newest === 'wan_down') return { icon: ICONS.wan, tone: 'warning' };
  if (newest === 'commit_failed') return { icon: ICONS.system, tone: 'warning' };
  if (newest === 'quota_exceeded') return { icon: ICONS.limits, tone: 'danger' };
  if (newest === 'wifi_disconnect') return { icon: 'wifiOff', tone: 'muted' };
  if (newest === 'device_offline') return { icon: ICONS.presence, tone: 'muted' };
  return { icon: ICONS[row.group], tone: 'accent' };
}
```

- [ ] **Step 5: 运行，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline/text.test.ts src/i18n/i18n.test.ts`
Expected: PASS（`namespace timeline` 的三条 i18n 检查也通过）。

Run: `npm run typecheck`
Expected: 无错误（`t(\`timeline:type.${…}\`)` 按 `TimelineType` 的每个成员检查键存在）。

- [ ] **Step 6: 提交**

```bash
git add src/i18n/locales/en/timeline.json src/i18n/locales/zh-CN/timeline.json src/i18n/resources.ts src/features/timeline/text.ts src/features/timeline/text.test.ts
git commit -m "feat(timeline): texts, times, icons and the timeline namespace"
```

---

### Task 6: 时间线页、列表分区、更多页入口、搜索目录

**Files:**
- Create: `src/features/timeline/TimelineSection.tsx`
- Create: `src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx`
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/more/index.tsx`
- Modify: `src/features/navigation/catalog.ts:200-201`
- Test: `src/features/timeline/timeline-screen.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `buildRows`、`dayRange`、`filterItems`、`toItems`、`TIMELINE_GROUPS`、`TimelineGroup`、`TimelineRow`；Task 3 的 `useTimeline`、`useRefreshTimeline`、`TIMELINE_MAX`；Task 5 的 `describeItem`、`describeRow`、`rowLook`、`rowTime`、`dayLabel`、`Tone`；现有 `AgentGate`、`useAgentDevices`、`useAgentStatus`、`useDeviceLabels`、`SelectSheet`、`ListRow`/`ListSection`、`GlassButton`、`Badge`
- Produces:
  - `TIMELINE_PAGE = '/more/timeline'`
  - `useToneColor(): (tone: Tone) => string`
  - `TimelineSection(props: { rows: readonly TimelineRow[]; empty: string; title?: string; footer?: string; withDay?: boolean; names?: boolean; children?: ReactNode })`；行的 testID 为 `timeline-row-<row.key>`
  - 路由 `/more/timeline`，参数 `mac?`（URL 编码的 MAC）；testID：`timeline-group`、`timeline-device`、`timeline-earlier`、`timeline-later`、`timeline-more`；更多页行 `more-timeline`

- [ ] **Step 1: 写失败的测试**

`src/features/timeline/timeline-screen.test.tsx`：

```tsx
/**
 * The timeline page against the demo router: a day of rows, the printer's evening dropouts merged into one
 * row that opens in place, and the group filter.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import Timeline from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockParams: { mac?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    HeaderButton: () => null,
  };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

const MERGED = 'Online / Offline ×6';

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  delete mockParams.mac;
});

it("shows yesterday with the printer's dropouts merged, opens the row and filters by group", async () => {
  await render(wrap(<Timeline />));
  await waitFor(() => expect(screen.getByTestId('timeline-earlier')).toBeTruthy(), { timeout: 30_000 });
  expect(screen.getByText('Today')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('timeline-earlier'));
  expect(screen.getByText('Yesterday')).toBeTruthy();
  await screen.findByText(MERGED, {}, { timeout: 30_000 });
  // The row is titled with the device's name once the device list has loaded (the MAC until then).
  await waitFor(() => expect(screen.getAllByText('HP-LaserJet').length).toBeGreaterThan(0));

  // Opening the merged row lists its six events under it.
  const before = screen.queryAllByText('Offline').length;
  await fireEvent.press(screen.getByText(MERGED));
  expect(screen.queryAllByText('Offline')).toHaveLength(before + 3);
  expect(screen.queryAllByText('Online').length).toBeGreaterThanOrEqual(3);

  // Internet only: the printer's row goes away.
  await fireEvent.press(screen.getByTestId('timeline-group'));
  await fireEvent.press(screen.getByTestId('select-wan'));
  await waitFor(() => expect(screen.queryByText(MERGED)).toBeNull());
});

it('opens filtered to the device named in the link', async () => {
  const printer = getDemoConnection().state.devices.find((d) => d.hostname === 'HP-LaserJet')!;
  mockParams.mac = encodeURIComponent(printer.mac);
  await render(wrap(<Timeline />));
  await waitFor(() => expect(screen.getByTestId('timeline-earlier')).toBeTruthy(), { timeout: 30_000 });
  await fireEvent.press(screen.getByTestId('timeline-earlier'));
  await screen.findByText(MERGED, {}, { timeout: 30_000 });
  // Every row is the printer's, so rows are titled with what happened: the name shows only once, as the
  // value of the device filter row (the device sheet is closed and renders nothing).
  await waitFor(() => expect(screen.queryAllByText('HP-LaserJet')).toHaveLength(1));
});
```

（`resetDemoConnection()` 之后 `getDemoConnection()` 新建的演示路由器用默认种子，MAC 和页面用的那台相同。）

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline/timeline-screen.test.tsx`
Expected: FAIL，找不到模块 `@/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline`。

- [ ] **Step 3: 列表分区**

`src/features/timeline/TimelineSection.tsx`：

```tsx
import { useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { useDeviceLabels } from '@/features/traffic/labels';
import { useLang, useT } from '@/i18n';
import { Icon } from '@/ui/Icon';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Badge } from '@/ui/Status';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { formatClock, formatDayTime } from '@/utils/dates';

import type { TimelineRow } from './model';
import { describeItem, describeRow, rowLook, rowTime, type Tone } from './text';

/** The timeline page. Pushed from any tab it opens on that tab (shared routes), so back returns there. */
export const TIMELINE_PAGE = '/more/timeline';

export function useToneColor(): (tone: Tone) => string {
  const { colors } = useTheme();
  return (tone) =>
    ({ accent: colors.accent, muted: colors.textSecondary, warning: colors.warning, danger: colors.danger })[tone];
}

/**
 * Timeline rows in a list section: icon, the device's name (unless `names` is off: every row is the same
 * device), what happened and when. A merged row opens in place to its events, newest first.
 */
export function TimelineSection({
  rows,
  empty,
  title,
  footer,
  withDay = false,
  names = true,
  children,
}: {
  rows: readonly TimelineRow[];
  /** The only row when there are none. */
  empty: string;
  title?: string;
  footer?: string;
  /** Show the date with the time (ranges longer than a day). */
  withDay?: boolean;
  names?: boolean;
  /** Rows after the timeline rows ("Show more", "Full timeline"). */
  children?: ReactNode;
}) {
  const t = useT();
  const lang = useLang();
  const { colors } = useTheme();
  const tone = useToneColor();
  const label = useDeviceLabels();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const out: ReactElement[] = [];
  for (const row of rows) {
    const look = rowLook(row);
    const text = describeRow(t, row, lang);
    const merged = row.items.length > 1;
    const expanded = merged && open.has(row.key);
    const named = names && !!row.mac;
    out.push(
      <ListRow
        key={row.key}
        icon={look.icon}
        iconColor={tone(look.tone)}
        title={named ? label(row.mac!).name : text}
        subtitle={named ? text : undefined}
        value={rowTime(row, lang, withDay)}
        badges={row.severe ? <Badge label={t('timeline:severe')} tone="danger" /> : undefined}
        right={
          merged ? (
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={16} color={colors.textTertiary} />
          ) : undefined
        }
        onPress={merged ? () => toggle(row.key) : undefined}
        testID={`timeline-row-${row.key}`}
      />,
    );
    if (!expanded) continue;
    row.items.forEach((item, i) => {
      out.push(
        <ListRow
          key={`${row.key}/${i}`}
          left={<View style={styles.indent} />}
          title={describeItem(t, item, lang)}
          value={withDay ? formatDayTime(item.ts, lang) : formatClock(item.ts, { seconds: true })}
          detail={false}
        />,
      );
    });
  }

  return (
    <ListSection title={title} footer={footer}>
      {out.length ? out : <ListRow title={empty} detail={false} />}
      {children}
    </ListSection>
  );
}

const styles = StyleSheet.create({
  // Lines a merged row's events up under its text (the 20 pt icon column).
  indent: { width: 20 },
});
```

- [ ] **Step 4: 时间线页**

`src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx`：

```tsx
import { useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { AgentInfo } from '@/api/services/agent';
import { TIMELINE_MAX } from '@/api/services/timeline';
import { AgentGate } from '@/features/agent/AgentGate';
import {
  buildRows,
  dayRange,
  filterItems,
  TIMELINE_GROUPS,
  toItems,
  type TimelineGroup,
} from '@/features/timeline/model';
import { dayLabel } from '@/features/timeline/text';
import { TimelineSection } from '@/features/timeline/TimelineSection';
import { useDeviceLabels } from '@/features/traffic/labels';
import { useAgentDevices, useRefreshTimeline, useTimeline } from '@/hooks/agent-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { SelectSheet, type SelectOption } from '@/ui/SelectSheet';
import { spacing } from '@/ui/theme/tokens';

const ALL = 'all';
type GroupChoice = TimelineGroup | typeof ALL;
/** Rows rendered at first and per "show more": the list is not virtualised. */
const PAGE_ROWS = 150;

/** Unified timeline (design E): one day of the plugin's events and outages, by group and device. */
export default function Timeline() {
  const t = useT();
  const params = useLocalSearchParams<{ mac?: string }>();
  const [now, setNow] = useState(() => new Date());
  const refresh = useRefreshTimeline();
  const mac = params.mac ? decodeURIComponent(params.mac) : null;
  return (
    <Screen
      title={t('timeline:title')}
      onRefresh={() => {
        setNow(new Date());
        return refresh();
      }}>
      <AgentGate>{(info) => <Content info={info} now={now} initialMac={mac} />}</AgentGate>
    </Screen>
  );
}

function Content({ info, now, initialMac }: { info: AgentInfo; now: Date; initialMac: string | null }) {
  const t = useT();
  const lang = useLang();
  const label = useDeviceLabels();
  const devices = useAgentDevices(true).data;
  const [offset, setOffset] = useState(0);
  const [group, setGroup] = useState<GroupChoice>(ALL);
  const [mac, setMac] = useState(initialMac);
  const [picker, setPicker] = useState<'group' | 'device' | null>(null);
  const [shown, setShown] = useState(PAGE_ROWS);
  const { start, end } = dayRange(offset, now);
  // The plugin keeps events for `event_days`: older days would only come back empty.
  const oldest = Math.max(1, info.retention.eventDays || 90) - 1;
  const timeline = useTimeline({
    start,
    end,
    mac: mac ?? undefined,
    outages: info.capabilities.includes('latency'),
  });
  const data = timeline.data;
  const rows = useMemo(
    () =>
      data
        ? buildRows(filterItems(toItems(data.events, data.outages), { group: group === ALL ? undefined : group }))
        : null,
    [data, group],
  );

  // Quotas and anomaly detection only on plugins that have them.
  const groups = TIMELINE_GROUPS.filter(
    (g) =>
      (g !== 'limits' || info.capabilities.includes('quotas')) &&
      (g !== 'anomaly' || info.capabilities.includes('anomaly')),
  );
  const groupOptions: SelectOption<GroupChoice>[] = [
    { value: ALL, label: t('timeline:group.all') },
    ...groups.map((g) => ({ value: g, label: t(`timeline:group.${g}`) })),
  ];
  const deviceOptions: SelectOption<string>[] = [
    { value: ALL, label: t('timeline:filter.allDevices') },
    ...(devices ?? [])
      .map((d) => ({ value: d.mac, label: label(d.mac).name, detail: d.mac }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const go = (next: number) => {
    setOffset(next);
    setShown(PAGE_ROWS);
  };

  return (
    <>
      <ListSection>
        <ListRow
          icon="filter"
          title={t('timeline:filter.group')}
          value={t(`timeline:group.${group}`)}
          chevron
          onPress={() => setPicker('group')}
          testID="timeline-group"
        />
        <ListRow
          icon="devices"
          title={t('timeline:filter.device')}
          value={mac ? label(mac).name : t('timeline:filter.allDevices')}
          chevron
          onPress={() => setPicker('device')}
          testID="timeline-device"
        />
      </ListSection>

      <View style={styles.dayBar}>
        <GlassButton
          icon="chevronLeft"
          label={t('timeline:day.earlier')}
          compact
          disabled={offset >= oldest}
          onPress={() => go(offset + 1)}
          testID="timeline-earlier"
        />
        <AppText variant="headline" align="center" style={styles.day}>
          {dayLabel(t, start, offset, lang)}
        </AppText>
        <GlassButton
          icon="chevronRight"
          label={t('timeline:day.later')}
          compact
          disabled={offset === 0}
          onPress={() => go(offset - 1)}
          testID="timeline-later"
        />
      </View>

      {timeline.isError ? (
        <ErrorState error={timeline.error} onRetry={() => void timeline.refetch()} />
      ) : rows && data ? (
        <TimelineSection
          rows={rows.slice(0, shown)}
          names={!mac}
          empty={t('timeline:empty')}
          footer={data.truncated ? t('timeline:truncated', { n: TIMELINE_MAX }) : undefined}>
          {rows.length > shown ? (
            <ListRow
              key="more"
              title={t('timeline:showMore', { n: Math.min(PAGE_ROWS, rows.length - shown) })}
              onPress={() => setShown(shown + PAGE_ROWS)}
              testID="timeline-more"
            />
          ) : null}
        </TimelineSection>
      ) : (
        <Skeleton height={240} radius={16} />
      )}

      <SelectSheet
        visible={picker === 'group'}
        title={t('timeline:filter.group')}
        options={groupOptions}
        value={group}
        onSelect={(g) => {
          setPicker(null);
          setGroup(g);
          setShown(PAGE_ROWS);
        }}
        onCancel={() => setPicker(null)}
      />
      <SelectSheet
        visible={picker === 'device'}
        title={t('timeline:filter.device')}
        options={deviceOptions}
        value={mac ?? ALL}
        onSelect={(v) => {
          setPicker(null);
          setMac(v === ALL ? null : v);
          setShown(PAGE_ROWS);
        }}
        onCancel={() => setPicker(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  dayBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  day: { flex: 1 },
});
```

- [ ] **Step 5: 更多页入口和搜索目录**

`src/app/(tabs)/(overview,devices,wireless,network,more)/more/index.tsx`：

在 import 区加（放在 `import { useCapabilities } from '@/hooks/router-queries';` 之前）：

```ts
import { useAgentStatus } from '@/hooks/agent-queries';
```

在 `const caps = useCapabilities();` 之后加：

```ts
  // The timeline only exists with the plugin: without it the row is left out (design E).
  const agentOk = useAgentStatus().data?.state === 'ok';
```

在"路由器"分组里 `testID="more-logs"` 那个 `ListRow` 之后、`testID="more-agent"` 之前加：

```tsx
              {agentOk ? (
                <ListRow
                  title={t('timeline:title')}
                  icon="calendar"
                  chevron
                  disabled={!hasRouter}
                  onPress={() => open('/more/timeline')}
                  testID="more-timeline"
                />
              ) : null}
```

`src/features/navigation/catalog.ts`：在 `{ title: 'more:logs', … }` 那行之后加：

```ts
  {
    title: 'timeline:title',
    icon: 'calendar',
    path: '/more/timeline',
    section: 'more:router',
    keywords: ['events', 'history', 'activity', '动态', '记录'],
    ...R,
  },
```

- [ ] **Step 6: 运行，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline src/features/navigation`
Expected: PASS（`catalog.test.ts` 确认 `/more/timeline` 路由文件存在、`timeline:title` 两种语言都有）。

如果第二个用例里 `HP-LaserJet` 的计数不是 1（`SelectSheet` 不可见时返回 `null`，`names={!mac}` 让行标题不带设备名），用 `screen.debug()` 看是谁多渲染了名字，修实现而不是改断言。

Run: `npm run typecheck && npx eslint src/features/timeline "src/app/(tabs)/(overview,devices,wireless,network,more)/more" src/features/navigation --max-warnings 0`
Expected: 无错误、无警告。

- [ ] **Step 7: 提交**

```bash
git add src/features/timeline/TimelineSection.tsx src/features/timeline/timeline-screen.test.tsx "src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx" "src/app/(tabs)/(overview,devices,wireless,network,more)/more/index.tsx" src/features/navigation/catalog.ts
git commit -m "feat(timeline): timeline page with day paging, group and device filters"
```

---

### Task 7: 概览页"最近动态"卡片和设备详情分区

**Files:**
- Create: `src/features/timeline/RecentActivityCard.tsx`
- Create: `src/features/timeline/DeviceTimelineSection.tsx`
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx`
- Modify: `src/features/devices/DeviceDetail.tsx`
- Test: `src/features/timeline/entries.test.tsx`

**Interfaces:**
- Consumes: `buildRows`、`toItems`、`recentRange`（Task 2）；`useTimeline`（Task 3）；`describeRow`、`rowLook`、`rowTime`（Task 5）；`TimelineSection`、`TIMELINE_PAGE`、`useToneColor`（Task 6）；现有 `useAgentStatus`、`useOpenPage`、`useDeviceLabels`、`GlassCard`
- Produces:
  - `RecentActivityCard()`：插件可用时渲染，testID `card-timeline`（整张卡可点，进 `TIMELINE_PAGE`），每行 testID `timeline-compact-<row.key>`，最多 5 行；否则返回 `null`
  - `DeviceTimelineSection({ mac }: { mac: string })`：插件可用时渲染最多 3 行 + "全部动态"（testID `device-timeline`，进 `/more/timeline?mac=<编码后的 MAC>`）；否则返回 `null`

- [ ] **Step 1: 写失败的测试**

`src/features/timeline/entries.test.tsx`：

```tsx
/** The timeline's two entry points against the demo router: the overview card and the device section. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getDemoConnection, resetDemoConnection } from '@/api/connection/manager';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

import { DeviceTimelineSection } from './DeviceTimelineSection';
import { RecentActivityCard } from './RecentActivityCard';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: jest.fn(), canGoBack: () => false }),
  useNavigation: () => ({ getState: () => undefined }),
  useIsFocused: () => true,
}));

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => initI18n('en'));
beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
});

it('the overview card shows at most five recent rows and opens the timeline', async () => {
  await render(wrap(<RecentActivityCard />));
  await waitFor(() => expect(screen.queryAllByTestId(/^timeline-compact-/).length).toBeGreaterThan(0), {
    timeout: 30_000,
  });
  expect(screen.queryAllByTestId(/^timeline-compact-/).length).toBeLessThanOrEqual(5);
  await fireEvent.press(screen.getByTestId('card-timeline'));
  expect(mockPush).toHaveBeenCalledWith('/more/timeline');
});

it("the device section lists the device's latest rows and opens its timeline", async () => {
  const printer = getDemoConnection().state.devices.find((d) => d.hostname === 'HP-LaserJet')!;
  await render(wrap(<DeviceTimelineSection mac={printer.mac} />));
  // One merged row per evening; the section keeps the latest three.
  const merged = await screen.findAllByText('Online / Offline ×6', {}, { timeout: 30_000 });
  expect(merged.length).toBeGreaterThanOrEqual(1);
  expect(screen.queryAllByTestId(/^timeline-row-/).length).toBeLessThanOrEqual(3);
  await fireEvent.press(screen.getByTestId('device-timeline'));
  expect(mockPush).toHaveBeenCalledWith(`/more/timeline?mac=${encodeURIComponent(printer.mac)}`);
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline/entries.test.tsx`
Expected: FAIL，`Cannot find module './DeviceTimelineSection'`。

- [ ] **Step 3: 概览卡片**

`src/features/timeline/RecentActivityCard.tsx`：

```tsx
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import type { AgentInfo } from '@/api/services/agent';
import { useDeviceLabels } from '@/features/traffic/labels';
import { useAgentStatus, useTimeline } from '@/hooks/agent-queries';
import { useLang, useT } from '@/i18n';
import { AppText } from '@/ui/AppText';
import { Skeleton } from '@/ui/Feedback';
import { GlassCard } from '@/ui/GlassCard';
import { Icon } from '@/ui/Icon';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { spacing } from '@/ui/theme/tokens';

import { buildRows, recentRange, toItems } from './model';
import { describeRow, rowLook, rowTime } from './text';
import { TIMELINE_PAGE, useToneColor } from './TimelineSection';

const CARD_ROWS = 5;

/** Overview card (design E): the latest timeline rows of the last week; hidden without the plugin. */
export function RecentActivityCard() {
  const status = useAgentStatus();
  return status.data?.state === 'ok' ? <RecentActivity info={status.data.info} /> : null;
}

function RecentActivity({ info }: { info: AgentInfo }) {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const { colors } = useTheme();
  const tone = useToneColor();
  const label = useDeviceLabels();
  const timeline = useTimeline({ ...recentRange(), outages: info.capabilities.includes('latency'), max: 200 });
  const rows = timeline.data
    ? buildRows(toItems(timeline.data.events, timeline.data.outages)).slice(0, CARD_ROWS)
    : null;
  return (
    <Pressable accessibilityRole="button" onPress={() => nav.push(TIMELINE_PAGE)} testID="card-timeline">
      <GlassCard
        title={t('timeline:card.title')}
        icon="calendar"
        accessory={<Icon name="chevronRight" size={16} color={colors.textTertiary} />}>
        {!rows ? (
          <Skeleton height={100} radius={12} />
        ) : rows.length ? (
          <View style={styles.rows}>
            {rows.map((row) => {
              const look = rowLook(row);
              const text = describeRow(t, row, lang);
              return (
                <View key={row.key} style={styles.row} testID={`timeline-compact-${row.key}`}>
                  <Icon name={look.icon} size={15} color={tone(look.tone)} />
                  <AppText variant="subhead" numberOfLines={1} style={styles.text}>
                    {row.mac ? `${label(row.mac).name} · ${text}` : text}
                  </AppText>
                  <AppText variant="footnote" tone="secondary">
                    {rowTime(row, lang, true)}
                  </AppText>
                </View>
              );
            })}
          </View>
        ) : (
          <AppText variant="subhead" tone="secondary">
            {t('timeline:card.empty')}
          </AppText>
        )}
      </GlassCard>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  rows: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.s },
  text: { flex: 1 },
});
```

- [ ] **Step 4: 设备详情分区**

`src/features/timeline/DeviceTimelineSection.tsx`：

```tsx
import { useOpenPage } from '@/features/navigation/tabs';
import { useAgentStatus, useTimeline } from '@/hooks/agent-queries';
import { useT } from '@/i18n';
import { ListRow } from '@/ui/ListSection';

import { buildRows, recentRange, toItems } from './model';
import { TIMELINE_PAGE, TimelineSection } from './TimelineSection';

const DEVICE_ROWS = 3;

/** Device sheet (design E): this device's latest timeline rows and a link to its full timeline. */
export function DeviceTimelineSection({ mac }: { mac: string }) {
  const status = useAgentStatus();
  return status.data?.state === 'ok' ? <DeviceTimeline mac={mac} /> : null;
}

function DeviceTimeline({ mac }: { mac: string }) {
  const t = useT();
  const openPage = useOpenPage();
  const timeline = useTimeline({ ...recentRange(), mac, max: 200 });
  const rows = timeline.data ? buildRows(toItems(timeline.data.events)).slice(0, DEVICE_ROWS) : [];
  return (
    <TimelineSection
      title={t('timeline:device.title')}
      rows={rows}
      withDay
      names={false}
      empty={timeline.data ? t('timeline:device.empty') : t('loading')}>
      {/* From the sheet this closes it and pushes the page onto the tab underneath (useOpenPage). */}
      <ListRow
        key="all"
        icon="calendar"
        title={t('timeline:device.all')}
        chevron
        onPress={() => openPage(`${TIMELINE_PAGE}?mac=${encodeURIComponent(mac)}`)}
        testID="device-timeline"
      />
    </TimelineSection>
  );
}
```

- [ ] **Step 5: 放进概览页和设备详情**

`src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx`：

import 区在 `import { TabletopLayout } from '@/features/overview/TabletopLayout';` 之后加：

```ts
import { RecentActivityCard } from '@/features/timeline/RecentActivityCard';
```

桌面式折叠布局的 `bottom` 里，把

```tsx
              <Columns minWidth={300}>
                {status}
                <TodayTrafficCard />
                {actions}
              </Columns>
```

改成

```tsx
              <Columns minWidth={300}>
                {status}
                <TodayTrafficCard />
                <RecentActivityCard />
                {actions}
              </Columns>
```

普通布局里，把

```tsx
        <NetworkCheckCard />
        {status[2]}
```

改成

```tsx
        <NetworkCheckCard />
        <RecentActivityCard />
        {status[2]}
```

`src/features/devices/DeviceDetail.tsx`：import 区在 `import { DeviceTrafficEntry } from '@/features/traffic/DeviceTrafficEntry';` 之后加：

```ts
import { DeviceTimelineSection } from '@/features/timeline/DeviceTimelineSection';
```

把

```tsx
      <PresenceAlertSection mac={client.mac} name={client.name} />
```

改成

```tsx
      <PresenceAlertSection mac={client.mac} name={client.name} />

      <DeviceTimelineSection mac={client.mac} />
```

- [ ] **Step 6: 运行，确认通过**

Run: `npx jest --cacheDirectory E:/tmp/routelink-timeline/jest src/features/timeline "src/app/(tabs)/(overview,devices,wireless,network,more)/overview" src/features/overview`
Expected: PASS。

Run: `npm run typecheck`
Expected: 无错误。

- [ ] **Step 7: 提交**

```bash
git add src/features/timeline/RecentActivityCard.tsx src/features/timeline/DeviceTimelineSection.tsx src/features/timeline/entries.test.tsx "src/app/(tabs)/(overview,devices,wireless,network,more)/overview/index.tsx" src/features/devices/DeviceDetail.tsx
git commit -m "feat(timeline): recent activity on the overview and in the device sheet"
```

---

### Task 8: 总体验证

**Files:** 无新改动（只修验证中发现的问题）。

**Interfaces:**
- Consumes: Task 1–7 的全部产出
- Produces: 通过 `scripts/verify.sh` 的分支

- [ ] **Step 1: 跑门禁**

Run: `TMP=E:/tmp/routelink-timeline TEMP=E:/tmp/routelink-timeline scripts/verify.sh --cacheDirectory E:/tmp/routelink-timeline/jest`
Expected: 最后一行 `verify: ok`。失败时按输出修对应任务的代码（不放宽 lint、不跳过测试），修完重跑。

- [ ] **Step 2: 对照设计逐条核对**

逐条确认（全部应为"是"）：
- 时间线数据只来自 `agentEvents`（不带 `types`）和 `agentOutages`，App 没有另存副本。
- 六个组的类型归属与 Global Constraints 一致；`limit_applied` 和未知类型不显示；`wan_address`、`traffic_spike`、`upload_high`、`conns_high` 已有分组和文字，`severe` 显示"高危"徽标。
- 同设备同组间隔 ≤ 600 秒合并，合并行可展开。
- 按天分页用日历日；最早到 `eventDays` 天前。
- 三个入口（更多页、概览卡片、设备详情）在插件不可用时都不显示。
- 演示模式下三个入口都有内容，昨天能看到 `HP-LaserJet` 的合并行。

- [ ] **Step 3: 清理**

```bash
rm -rf E:/tmp/routelink-timeline
git status
```

Expected: 工作区干净（全部改动已在 Task 1–7 提交）。PR 另开（单独一个 PR，标题 `feat: unified timeline (homelab-os borrowing E)`），推送和开 PR 前先征得用户同意。

---

## 2. 给 F、G 计划的交接

- 时间线已经认得 `wan_address`、`traffic_spike`、`upload_high`、`conns_high`（`src/features/timeline/model.ts` 的 `TYPES`），文字在 `timeline:type.*` / `timeline:detail.*`，不需要再改分组。
- F：把地址文字接进时间线时，给 `TimelineItem` 加可选字段（例如 `address?: string`），在页面里用 `agentWanAddresses` 的记录按 `ts` 对上 `wan_address` 事件后填入，`describeItem` 的 `wan_address` 分支在有地址时显示地址。演示数据和 `AgentEventType` 的新成员由 F 加。
- G：`AgentEventType` 的三种新类型、演示数据里的一次流量突增由 G 加；时间线的"流量异常"筛选项在 `info.capabilities` 含 `anomaly` 时自动出现。

## 3. 自查记录

- 设计 §E 每一条：数据（Task 3）、分组 / 合并 / 按天（Task 2）、页面和筛选（Task 6）、概览卡片和设备详情（Task 7）、没装插件不显示（Task 6 Step 5、Task 7 Step 3/4）、保留期跟随插件（Task 6 `oldest`）。
- 设计 §测试：时间线合并的纯函数测试（Task 2）、演示契约测试（Task 4）、i18n（Task 5）、`scripts/verify.sh`（Task 8）。
- 名字一致性：`getTimeline` / `TimelineQuery` / `TimelineData` / `TIMELINE_MAX`（Task 3）；`toItems` / `filterItems` / `buildRows` / `dayRange` / `recentRange` / `MERGE_GAP` / `TIMELINE_GROUPS`（Task 2）；`describeItem` / `describeRow` / `rowTime` / `rowLook` / `dayLabel` / `Tone`（Task 5）；`TimelineSection` / `TIMELINE_PAGE` / `useToneColor`（Task 6）；`RecentActivityCard` / `DeviceTimelineSection`（Task 7）。
