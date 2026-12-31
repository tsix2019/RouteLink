# 流量异常检测（插件 1.2.0）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 方案：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"方案"）的 §0 总体、§G、§测试。
> **前提**：F（WAN 地址变化记录）已合入 main。开工前确认：
> `grep -n RL_EV_WAN_ADDRESS openwrt/routelinkd/src/core/events.h` 有结果（值 16，紧跟 `RL_EV_LIMIT_APPLIED`），
> `grep -n '"wan_addresses"' openwrt/routelinkd/src/sys/api.c` 有结果，`grep -n "'wan_address'" src/api/services/agent.ts` 有结果。
> 任何一条没有就停下，先合 F。
> E（统一时间线）按它的计划先于 F、G 合入：它已给 `AgentEvent` 加了 `severe?: boolean`、让 `parseEvents` 读 `severe`，时间线也已经认识并描述这三种类型（`src/features/timeline/text.ts` 的 `describeItem`）。`grep -n "severe" src/api/services/agent.ts` 有结果即说明 E 已合入；没合入时 Task 6 里标明"E 未合入时"的步骤要做。

**Goal:** routelinkd 按设备检测流量突增、持续高上行和并发连接偏高，记成事件、按订阅推送；App 和 LuCI 能订阅、能看到；插件版本升到 1.2.0。

**Architecture:** 纯逻辑放 `core/anomaly.c`（每台设备两个 60 格的分钟环 + 15 分钟段的滑动平均 + 每种异常的冷却），由 `sys/daemon.c` 的分钟级 `on_close` 喂入互联网类记录；结果写成 `RL_EV_TRAFFIC_SPIKE` / `RL_EV_UPLOAD_HIGH` / `RL_EV_CONNS_HIGH` 事件（`a` = 低 62 位数值 + 第 62 位高危），ubus `events` 拆成 `value` + `severe`；推送走现有 `core/notify` 的批次，新增种类 `RL_NE_ANOMALY` 和订阅位 `RL_NS_ANOMALY = 16`。App 侧只加类型、解析、文案、推送订阅项和演示数据。

**Tech Stack:** C11 + CMake（routelinkd，host 单测在 Docker 里跑 ASan/UBSan）；LuCI JS；Expo SDK 57 / React Native 0.86 / TypeScript / jest-expo / React Query / i18next。

## Global Constraints

- 事件编号（存盘是数字，只能追加）：`RL_EV_WAN_ADDRESS = 16`（F）、`RL_EV_TRAFFIC_SPIKE = 17`、`RL_EV_UPLOAD_HIGH = 18`、`RL_EV_CONNS_HIGH = 19`，`RL_EV_TYPE_END = 20`，必须 ≤ 32（`type_mask` 是 32 位）。名字：`traffic_spike`、`upload_high`、`conns_high`。
- 事件 `a`：低 62 位放数值，第 62 位（`1 << 62`）置 1 表示高危；ubus `events` 对这三种类型总是输出 `value`（数值）和布尔 `severe`，App 不碰位运算。
- `info.capabilities` 加 `anomaly`（构建支持即列出）；`info.modules` 在检测运行时（流量统计在跑且 `main.anomaly` 开）列出 `anomaly`。`AGENT_API` 不变（仍是 1）。
- 推送订阅名 `anomaly`，位 `RL_NS_ANOMALY = 16`，UCI `list events 'anomaly'`；新渠道默认**不**订阅（App 的 `BLANK`、LuCI 的默认值都不含它）。
- UCI：`routelink.main.anomaly`，默认 `'1'`（代码默认也是开，旧配置文件没有这一项时同样开启）。
- 阈值（方案原文，写成常量；文中 MB 一律按 MiB = 2^20 字节，与推送文案的 `human_bytes` 一致）：
  - 流量突增：最近 15 分钟 ≥ 80 MB，已观察 ≥ 4 段，且 ≥ 平均值 × 3.5（平均值低于 4 MB 时按 4 MB 计）；≥ 6 倍或 ≥ 500 MB 为高危。`a` = 15 分钟字节数。
  - 持续高上行：最近 60 分钟上行 ≥ 30 MB 且占 ≥ 45%；≥ 200 MB 为高危。`a` = 60 分钟上行字节数。
  - 并发连接偏高：连接数 ≥ 150。`a` = 连接数（方案没定义高危，这里从不高危）。
  - 冷却：同一设备同一种异常 1 小时内只报一次。滑动平均权重约合 24 小时（96 段）。
- 不检测：路由器本机（`RL_DEV_ROUTER`）、无法识别的地址（`RL_DEV_UNKNOWN`）、WAN 计数（`RL_DEV_WAN`）、非互联网类流量；只在网关角色运行（只有 AP 角色的路由器没有完整外网流量，也根本不记流量）。
- 内存：每台有过外网流量的设备 504 字节（`2 × 60 × 4` 字节的环 + 平均值 + 3 个冷却时间 + 段数），外加每个设备索引一个指针；256 台约 127 KiB。
- 插件版本 1.1.1 → 1.2.0：`openwrt/routelinkd/Makefile`、`openwrt/luci-app-routelink/Makefile` 的 `PKG_VERSION`，`openwrt/RELEASE_NOTES.md` 加 "New in 1.2.0"。App 侧没有写死的插件版本号（版本来自发布源）。
- 代码和注释用英文；新界面字符串同时进 `src/i18n/locales/en` 和 `zh-CN`，键、`{{变量}}` 一致，不能有空串（`i18n.test.ts` 把关）；LuCI 新字符串进 `po/templates/routelink.pot`（`node scripts/luci-i18n-scan.js` 生成）和 `po/zh_Hans/routelink.po`。
- 仓库里不放真实数据：测试 MAC 用 `AA:BB:CC:…`，地址用实验网段或文档网段。
- 大文件和缓存放 E 盘：跑 jest 前 `export TMP=E:/tmp/routelink-g-anomaly TEMP=E:/tmp/routelink-g-anomaly`，`npx jest` 一律加 `--cacheDirectory E:/tmp/routelink-g-anomaly/jest`（下文命令为简洁省略，执行时加上）；做完删掉 `E:/tmp/routelink-g-anomaly`。
- Docker 测试路由器是各工作树共用的：集成测试用私有实例（`RL_AGENT_NAME=rl-g RL_AGENT_NET=60 RL_AGENT_PORT=18680`），不要 `up` 默认实例。
- 每个任务结束前 `scripts/verify.sh`（App 侧任务）或 `scripts/agent-test.sh`（C 侧任务）通过；`--max-warnings 0`。提交只在本地，不推送。

---

## 文件结构

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `openwrt/routelinkd/src/core/events.{h,c}` | 改 | 三种新事件类型、名字；`rl_event_pack/value/severe/graded` |
| `openwrt/routelinkd/src/core/anomaly.{h,c}` | 新建 | 检测器：分钟环、滑动平均、规则、冷却（纯逻辑） |
| `openwrt/routelinkd/src/tests/test_anomaly.c` | 新建 | 检测器单测 |
| `openwrt/routelinkd/src/tests/test_events.c` | 改 | 新类型编号、打包往返 |
| `openwrt/routelinkd/src/core/notify.{h,c}` | 改 | `RL_NE_ANOMALY`、`RL_NS_ANOMALY`、中英文文案 |
| `openwrt/routelinkd/src/core/ha.c` | 改 | Home Assistant 事件实体认识 `anomaly`（否则会发成 `unknown`） |
| `openwrt/routelinkd/src/tests/test_notify.c`、`test_ha.c` | 改 | 文案、订阅、HA JSON |
| `openwrt/routelinkd/src/sys/config.{h,c}` | 改 | `main.anomaly` |
| `openwrt/routelinkd/src/sys/daemon.{h,c}` | 改 | 喂入、启动预热、复位、事件和推送 |
| `openwrt/routelinkd/src/sys/api.c` | 改 | capability、module、`events` 的 `value`/`severe` |
| `openwrt/routelinkd/files/routelink.config` | 改 | `option anomaly '1'`、订阅说明 |
| `test/agent/anomaly.agent.ts` | 新建 | 插件测试路由器上的 `conns_high`、`upload_high`、推送 |
| `openwrt/luci-app-routelink/htdocs/.../view/routelink/notify.js`、`settings.js`、`po/*` | 改 | 订阅项、检测开关、翻译 |
| `src/api/services/agent.ts`（+ test） | 改 | `AgentEventType`、`AgentEvent.severe`、`parseEvents` |
| `src/api/services/agent-rules.ts`（+ test） | 改 | `NOTIFY_EVENTS` 加 `anomaly`、`notifyEventsFor` |
| `src/api/connection/demo/agent.ts`、`demo/anomaly.contract.test.ts` | 改 / 新建 | 演示：能力、模块、一次流量突增 |
| `src/features/agent/anomaly.ts`（+ test） | 新建 | 事件 → 文案键和数值（设备流量页） |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/[mac].tsx` | 改 | 设备流量页的"流量异常"分区 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/more/agent/notify/[section].tsx` | 改 | 订阅项按能力显示 |
| `src/features/agent/notify-screen.test.tsx` | 新建 | 渠道页：新渠道的"流量异常"默认关 |
| `src/i18n/locales/{en,zh-CN}/{traffic,control}.json` | 改 | 文案 |
| `openwrt/routelinkd/Makefile`、`openwrt/luci-app-routelink/Makefile`、`openwrt/RELEASE_NOTES.md` | 改 | 1.2.0 |
| `docs/superpowers/specs/2026-10-05-routelink-agent-design.md` | 改 | 插件设计同步（§5.5 流量异常等） |

---

### Task 1: 事件类型和打包

**Files:**
- Modify: `openwrt/routelinkd/src/core/events.h`
- Modify: `openwrt/routelinkd/src/core/events.c`
- Test: `openwrt/routelinkd/src/tests/test_events.c`

**Interfaces:**
- Consumes: F 的 `RL_EV_WAN_ADDRESS`。
- Produces:
  - `RL_EV_TRAFFIC_SPIKE`、`RL_EV_UPLOAD_HIGH`、`RL_EV_CONNS_HIGH`（17、18、19）
  - `#define RL_EV_SEVERE (1ULL << 62)`、`#define RL_EV_VALUE_MASK (RL_EV_SEVERE - 1)`
  - `int64_t rl_event_pack(uint64_t value, bool severe);`（数值超出 62 位时截到 `RL_EV_VALUE_MASK`）
  - `uint64_t rl_event_value(int64_t a);`、`bool rl_event_severe(int64_t a);`
  - `bool rl_event_graded(rl_event_type t);`（这三种类型为真）

- [ ] **Step 1: 写失败的测试**

`test_events.c` 的 `names()` 末尾（F 加的 `RL_EV_WAN_ADDRESS` 断言之后）加：

```c
	T_EQ_I64(RL_EV_TRAFFIC_SPIKE, 17);
	T_EQ_I64(RL_EV_UPLOAD_HIGH, 18);
	T_EQ_I64(RL_EV_CONNS_HIGH, 19);
	T_ASSERT(RL_EV_TYPE_END <= 32); /* type_mask has a bit per type */
	T_EQ_STR(rl_event_name(RL_EV_TRAFFIC_SPIKE), "traffic_spike");
	T_EQ_STR(rl_event_name(RL_EV_UPLOAD_HIGH), "upload_high");
	T_EQ_STR(rl_event_name(RL_EV_CONNS_HIGH), "conns_high");
```

在 `main()` 前加新测试，并在 `main()` 里 `T_RUN(names);` 之后加 `T_RUN(graded);`：

```c
static void graded(void)
{
	int64_t a = rl_event_pack(1288490189, true);
	T_EQ_U64(rl_event_value(a), 1288490189);
	T_ASSERT(rl_event_severe(a));
	a = rl_event_pack(180, false);
	T_EQ_U64(rl_event_value(a), 180);
	T_ASSERT(!rl_event_severe(a));
	/* too large for 62 bits: clamped, and never mistaken for severe */
	T_EQ_U64(rl_event_value(rl_event_pack(UINT64_MAX, false)), RL_EV_VALUE_MASK);
	T_ASSERT(!rl_event_severe(rl_event_pack(UINT64_MAX, false)));
	T_ASSERT(rl_event_graded(RL_EV_TRAFFIC_SPIKE));
	T_ASSERT(rl_event_graded(RL_EV_UPLOAD_HIGH));
	T_ASSERT(rl_event_graded(RL_EV_CONNS_HIGH));
	T_ASSERT(!rl_event_graded(RL_EV_WAN_UP));
	T_ASSERT(!rl_event_graded(RL_EV_WIFI_CONNECT));

	/* the packed value survives the file */
	fresh();
	rl_events *e = rl_events_open(path);
	rl_event x = { .ts = 100, .type = RL_EV_TRAFFIC_SPIKE, .dev = 3, .a = rl_event_pack(5ull << 30, true) };
	rl_events_add(e, &x);
	T_EQ_I64(rl_events_commit(e), 0);
	rl_events_close(e);
	e = rl_events_open(path);
	rl_event out[2];
	size_t n, total;
	rl_events_scan(e, 0, 1000, 1u << RL_EV_TRAFFIC_SPIKE, -1, 0, 2, out, &n, &total);
	T_EQ_U64(n, 1);
	T_EQ_U64(rl_event_value(out[0].a), 5ull << 30);
	T_ASSERT(rl_event_severe(out[0].a));
	rl_events_close(e);
}
```

- [ ] **Step 2: 确认失败**

Run: `scripts/agent-test.sh test_events`
Expected: 编译失败，`RL_EV_TRAFFIC_SPIKE` / `rl_event_pack` 未声明。

- [ ] **Step 3: 实现**

`events.h`：顶部 `#include <stddef.h>` 旁加 `#include <stdbool.h>`；枚举里 F 加的 `RL_EV_WAN_ADDRESS, …` 那一行之后、`RL_EV_TYPE_END` 之前加：

```c
	RL_EV_TRAFFIC_SPIKE, /* a = rl_event_pack(bytes in the last 15 min, severe) */
	RL_EV_UPLOAD_HIGH,   /* a = rl_event_pack(bytes sent in the last 60 min, severe) */
	RL_EV_CONNS_HIGH,    /* a = rl_event_pack(concurrent connections, false) */
```

文件末尾 `#endif` 前加：

```c
/*
 * Graded events (the traffic anomalies) carry a value and a severity in a: the value in the low 62 bits,
 * bit 62 set when severe. The API hands them out as value and severe.
 */
#define RL_EV_SEVERE (1ULL << 62)
#define RL_EV_VALUE_MASK (RL_EV_SEVERE - 1)
int64_t rl_event_pack(uint64_t value, bool severe);
uint64_t rl_event_value(int64_t a);
bool rl_event_severe(int64_t a);
bool rl_event_graded(rl_event_type t);
```

`events.c`：`NAMES` 表里 F 的 `[RL_EV_WAN_ADDRESS] = "wan_address",` 之后加：

```c
	[RL_EV_TRAFFIC_SPIKE] = "traffic_spike", [RL_EV_UPLOAD_HIGH] = "upload_high",
	[RL_EV_CONNS_HIGH] = "conns_high",
```

`rl_event_parse` 之后加：

```c
int64_t rl_event_pack(uint64_t value, bool severe)
{
	if (value > RL_EV_VALUE_MASK)
		value = RL_EV_VALUE_MASK;
	return (int64_t)(value | (severe ? RL_EV_SEVERE : 0));
}

uint64_t rl_event_value(int64_t a)
{
	return (uint64_t)a & RL_EV_VALUE_MASK;
}

bool rl_event_severe(int64_t a)
{
	return ((uint64_t)a & RL_EV_SEVERE) != 0;
}

bool rl_event_graded(rl_event_type t)
{
	return t == RL_EV_TRAFFIC_SPIKE || t == RL_EV_UPLOAD_HIGH || t == RL_EV_CONNS_HIGH;
}
```

- [ ] **Step 4: 确认通过**

Run: `scripts/agent-test.sh test_events`
Expected: `ok   names`、`ok   graded`，ctest `100% tests passed`。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/events.h openwrt/routelinkd/src/core/events.c openwrt/routelinkd/src/tests/test_events.c
git commit -m "feat(agent): traffic anomaly event types with value and severity"
```

---

### Task 2: 检测器 `core/anomaly`

**Files:**
- Create: `openwrt/routelinkd/src/core/anomaly.h`
- Create: `openwrt/routelinkd/src/core/anomaly.c`
- Test: `openwrt/routelinkd/src/tests/test_anomaly.c`（CMake 按 `tests/test_*.c` 和 `core/*.c` 自动收进来，不用改 `CMakeLists.txt`）

**Interfaces:**
- Consumes: Task 1 的事件类型；`rl_rec`（`core/rec.h`）、`RL_CLASS_INTERNET`（`core/classify.h`）。
- Produces（`core/anomaly.h`）：
  - `typedef enum { RL_ANOMALY_SPIKE, RL_ANOMALY_UPLOAD, RL_ANOMALY_CONNS, RL_ANOMALY_KINDS } rl_anomaly_kind;`
  - `typedef struct { rl_anomaly_kind kind; uint16_t dev; int64_t ts; uint64_t value; uint32_t ratio10; uint32_t share; bool severe; } rl_anomaly;`
  - `typedef void (*rl_anomaly_cb)(const rl_anomaly *a, void *ctx);`
  - `rl_anomaly_state *rl_anomaly_new(void);`、`void rl_anomaly_free(rl_anomaly_state *s);`、`void rl_anomaly_reset(rl_anomaly_state *s);`
  - `void rl_anomaly_feed(rl_anomaly_state *s, const rl_rec *r, rl_anomaly_cb cb, void *ctx);`（`cb == NULL`：只学习，用于启动预热）
  - `void rl_anomaly_mark(rl_anomaly_state *s, uint16_t dev, rl_anomaly_kind k, int64_t ts);`
  - `size_t rl_anomaly_bytes(const rl_anomaly_state *s);`
  - `rl_event_type rl_anomaly_event(rl_anomaly_kind k);`、`int rl_anomaly_kind_of(rl_event_type t);`（不是异常类型返回 -1）
  - 常量 `RL_AN_*`（见下），其中 daemon 要用 `RL_AN_COOLDOWN`（分钟）和 `RL_AN_PRIME_SEC`。

设计要点（写在实现里，测试按这些写）：

- 分钟号 `m = rec.ts / 60`；环下标 `m % 60`；每格存 KiB（四舍五入，`uint32_t` 饱和加），所以一分钟最多约 4 TiB，不会溢出。
- 段号 `m / 15`。新的分钟跨过段边界时，刚结束的那一段（环里 `last` 所在段的分钟）并入平均值；中间完全没有记录的段按 0 并入（最多 768 段，约 8 天，之后平均值已接近 0）；跳过的分钟清零。
- 平均值：前 96 段是累计平均（权重 `1/(段数+1)`），之后是 `1/96` 的指数平均。
- 同一分钟的第二条记录（关机前写出的半分钟、重启后的另一半）加进同一格；比环更旧（`last - m ≥ 60`）的记录丢弃。
- 规则只在记录属于最新一分钟时判断；突增比较的是"最近 15 分钟的滚动和"与"已结束各段的平均值"。

- [ ] **Step 1: 写失败的测试**

`openwrt/routelinkd/src/tests/test_anomaly.c`：

```c
#include <stdlib.h>

#include "t.h"

#include "core/anomaly.h"
#include "core/classify.h"

#define KIB 1024ull
#define MIB (1ull << 20)
/* minute 0 of the tests starts a 15-minute segment: its minute number is a multiple of 15 */
#define T0 ((int64_t)1800000000 - (1800000000 % 900))

typedef struct {
	rl_anomaly got[16];
	int n;
} sink;

static void on_anomaly(const rl_anomaly *a, void *ctx)
{
	sink *s = ctx;
	if (s->n < 16)
		s->got[s->n] = *a;
	s->n++;
}

static rl_rec rec(int minute, uint16_t dev, uint64_t rx, uint64_t tx, uint32_t conns)
{
	return (rl_rec){ .ts = T0 + (int64_t)minute * 60, .dev = dev, .cls = RL_CLASS_INTERNET, .rx = rx, .tx = tx,
			 .conns = conns };
}

/* Feeds minutes [from, to) of one device with the same bytes; returns how many anomalies came out. */
static int feed(rl_anomaly_state *st, sink *s, int from, int to, uint16_t dev, uint64_t rx, uint64_t tx)
{
	int before = s->n;
	for (int m = from; m < to; m++) {
		rl_rec r = rec(m, dev, rx, tx, 0);
		rl_anomaly_feed(st, &r, on_anomaly, s);
	}
	return s->n - before;
}

static int one(rl_anomaly_state *st, sink *s, rl_rec r)
{
	int before = s->n;
	rl_anomaly_feed(st, &r, on_anomaly, s);
	return s->n - before;
}

static void spike(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	T_EQ_I64(feed(st, &s, 0, 60, 1, MIB, 0), 0);      /* four segments of 15 MiB: the usual */
	T_EQ_I64(feed(st, &s, 60, 72, 1, 6 * MIB, 0), 0); /* 75 MiB in the last 15 minutes: below 80 MiB */
	T_EQ_I64(feed(st, &s, 72, 73, 1, 6 * MIB, 0), 1); /* 2 + 13 × 6 = 80 MiB */
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_SPIKE);
	T_EQ_I64(s.got[0].dev, 1);
	T_EQ_U64(s.got[0].value, 80 * MIB);
	T_EQ_I64(s.got[0].ratio10, 53); /* 80 / 15 */
	T_ASSERT(!s.got[0].severe);
	T_EQ_I64(s.got[0].ts, T0 + 73 * 60); /* end of the minute that set it off */
	/* an hour of cooldown, and by then the average has caught up: 90 MiB per segment is the usual now */
	T_EQ_I64(feed(st, &s, 73, 135, 1, 6 * MIB, 0), 0);
	rl_anomaly_free(st);
}

static void spike_needs_history(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	feed(st, &s, 0, 30, 1, MIB, 0);                    /* two segments only */
	T_EQ_I64(feed(st, &s, 30, 45, 1, 10 * MIB, 0), 0); /* 150 MiB, but not judged yet */
	rl_anomaly_free(st);
}

static void spike_severe_and_floor(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	feed(st, &s, 0, 60, 1, MIB, 0);
	T_EQ_I64(feed(st, &s, 60, 61, 1, 40 * MIB, 0), 0); /* 14 + 40 = 54 MiB */
	T_EQ_I64(feed(st, &s, 61, 62, 1, 40 * MIB, 0), 1); /* 13 + 80 = 93 MiB: 6.2 × the usual */
	T_EQ_U64(s.got[0].value, 93 * MIB);
	T_EQ_I64(s.got[0].ratio10, 62);
	T_ASSERT(s.got[0].severe);

	/* a device that is almost idle: its usual counts as 4 MiB */
	feed(st, &s, 0, 60, 2, KIB, 0);
	T_EQ_I64(feed(st, &s, 60, 62, 2, 30 * MIB, 0), 0); /* 60 MiB */
	T_EQ_I64(feed(st, &s, 62, 63, 2, 30 * MIB, 0), 1); /* 90 MiB + 12 KiB */
	T_EQ_U64(s.got[1].value, 90 * MIB + 12 * KIB);
	T_EQ_I64(s.got[1].ratio10, 225); /* against 4 MiB, not 15 KiB */
	T_ASSERT(s.got[1].severe);
	rl_anomaly_free(st);
}

static void upload(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	T_EQ_I64(feed(st, &s, 0, 29, 3, MIB, MIB), 0); /* 29 MiB sent */
	T_EQ_I64(feed(st, &s, 29, 30, 3, MIB, MIB), 1);
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_UPLOAD);
	T_EQ_U64(s.got[0].value, 30 * MIB);
	T_EQ_I64(s.got[0].share, 50);
	T_ASSERT(!s.got[0].severe);
	T_EQ_I64(feed(st, &s, 30, 60, 3, MIB, MIB), 0); /* cooldown */

	/* 60 MiB sent, but only 10 % of its traffic */
	T_EQ_I64(feed(st, &s, 0, 60, 4, 9 * MIB, MIB), 0);

	/* 250 MiB in one minute */
	T_EQ_I64(one(st, &s, rec(0, 5, MIB, 250 * MIB, 0)), 1);
	T_EQ_U64(s.got[1].value, 250 * MIB);
	T_EQ_I64(s.got[1].share, 99);
	T_ASSERT(s.got[1].severe);
	rl_anomaly_free(st);
}

static void conns(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	T_EQ_I64(one(st, &s, rec(0, 7, 0, 0, 149)), 0);
	T_EQ_I64(one(st, &s, rec(1, 7, 0, 0, 150)), 1);
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_CONNS);
	T_EQ_U64(s.got[0].value, 150);
	T_ASSERT(!s.got[0].severe);
	T_EQ_I64(one(st, &s, rec(2, 7, 0, 0, 400)), 0);  /* cooldown */
	T_EQ_I64(one(st, &s, rec(60, 7, 0, 0, 400)), 0); /* 59 minutes later */
	T_EQ_I64(one(st, &s, rec(61, 7, 0, 0, 400)), 1);
	T_EQ_U64(s.got[1].value, 400);

	/* the cooldown read back from the event log after a restart: an alert at the end of minute 9 */
	rl_anomaly_mark(st, 8, RL_ANOMALY_CONNS, T0 + 10 * 60);
	T_EQ_I64(one(st, &s, rec(30, 8, 0, 0, 200)), 0);
	T_EQ_I64(one(st, &s, rec(68, 8, 0, 0, 200)), 0);
	T_EQ_I64(one(st, &s, rec(69, 8, 0, 0, 200)), 1);
	rl_anomaly_free(st);
}

static void priming_only_learns(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	for (int m = 0; m < 60; m++) {
		rl_rec r = rec(m, 1, MIB, 0, 300);
		rl_anomaly_feed(st, &r, NULL, NULL);
	}
	/* nothing was reported while priming, so nothing is cooling down either */
	T_EQ_I64(one(st, &s, rec(60, 1, MIB, 0, 300)), 1);
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_CONNS);
	rl_anomaly_free(st);
}

static void ignored(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	const uint16_t pseudo[] = { RL_DEV_UNKNOWN, RL_DEV_ROUTER, RL_DEV_WAN };
	for (size_t i = 0; i < sizeof(pseudo) / sizeof(pseudo[0]); i++)
		T_EQ_I64(one(st, &s, rec(0, pseudo[i], 0, 300 * MIB, 1000)), 0);
	rl_rec lan = rec(0, 1, 0, 300 * MIB, 1000);
	lan.cls = RL_CLASS_LAN;
	T_EQ_I64(one(st, &s, lan), 0);
	T_EQ_U64(rl_anomaly_bytes(st), 0); /* nothing kept for them */
	rl_anomaly_free(st);
}

static void same_minute_and_gaps(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	/* the minute flushed before a shutdown comes again after the restart: the two add up */
	T_EQ_I64(one(st, &s, rec(0, 9, 0, 20 * MIB, 0)), 0);
	T_EQ_I64(one(st, &s, rec(0, 9, 0, 15 * MIB, 0)), 1);
	T_EQ_U64(s.got[0].value, 35 * MIB);

	/* minutes without a record are empty: an upload more than an hour ago no longer counts */
	T_EQ_I64(one(st, &s, rec(0, 10, 0, 29 * MIB, 0)), 0);
	T_EQ_I64(one(st, &s, rec(61, 10, 0, 2 * MIB, 0)), 0);
	/* a record older than the ring is dropped */
	T_EQ_I64(one(st, &s, rec(1, 10, 0, 100 * MIB, 0)), 0);
	rl_anomaly_free(st);
}

static void reset_and_memory(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	for (int dev = 0; dev < 256; dev++)
		one(st, &s, rec(0, (uint16_t)dev, MIB, MIB, 0));
	size_t bytes = rl_anomaly_bytes(st);
	T_ASSERT(bytes >= 256 * 480);                    /* two rings of 60 minutes */
	T_ASSERT(bytes <= 256 * (512 + sizeof(void *))); /* ~504 bytes a device plus its pointer */
	rl_anomaly_reset(st);
	T_EQ_U64(rl_anomaly_bytes(st), 0);

	/* forgotten, the cooldowns too */
	T_EQ_I64(one(st, &s, rec(0, 1, 0, 0, 200)), 1);
	rl_anomaly_reset(st);
	T_EQ_I64(one(st, &s, rec(1, 1, 0, 0, 200)), 1);
	rl_anomaly_free(st);
}

static void event_types(void)
{
	T_EQ_I64(rl_anomaly_event(RL_ANOMALY_SPIKE), RL_EV_TRAFFIC_SPIKE);
	T_EQ_I64(rl_anomaly_event(RL_ANOMALY_UPLOAD), RL_EV_UPLOAD_HIGH);
	T_EQ_I64(rl_anomaly_event(RL_ANOMALY_CONNS), RL_EV_CONNS_HIGH);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_TRAFFIC_SPIKE), RL_ANOMALY_SPIKE);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_UPLOAD_HIGH), RL_ANOMALY_UPLOAD);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_CONNS_HIGH), RL_ANOMALY_CONNS);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_WAN_UP), -1);
}

int main(void)
{
	T_RUN(spike);
	T_RUN(spike_needs_history);
	T_RUN(spike_severe_and_floor);
	T_RUN(upload);
	T_RUN(conns);
	T_RUN(priming_only_learns);
	T_RUN(ignored);
	T_RUN(same_minute_and_gaps);
	T_RUN(reset_and_memory);
	T_RUN(event_types);
	T_DONE();
}
```

- [ ] **Step 2: 确认失败**

Run: `scripts/agent-test.sh test_anomaly`
Expected: 编译失败，`core/anomaly.h: No such file or directory`。

- [ ] **Step 3: 实现**

`openwrt/routelinkd/src/core/anomaly.h`：

```c
/*
 * Traffic anomalies per device: a spike over 15 minutes against the device's usual 15 minutes, sustained
 * upload over an hour, many concurrent connections (thresholds from homelab-os). Pure: fed with the closed
 * minute records of the internet class; the daemon turns what comes out into events and push notices.
 *
 * Memory: about 504 bytes for every device that had internet traffic (two 60-minute rings in KiB, the moving
 * average, the segments seen, the last alert of each kind) plus a pointer per device index.
 */
#ifndef RL_ANOMALY_H
#define RL_ANOMALY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "core/events.h"
#include "core/rec.h"

/* MB here are MiB, as in the push messages. */
#define RL_AN_RING 60                       /* minutes kept per device */
#define RL_AN_SEG 15                        /* minutes per segment */
#define RL_AN_AVG_SEGS 96                   /* weight of the moving average: 96 segments = 24 hours */
#define RL_AN_SPIKE_MIN (80ull << 20)       /* bytes in 15 minutes */
#define RL_AN_SPIKE_FLOOR (4ull << 20)      /* the usual 15 minutes count as at least this */
#define RL_AN_SPIKE_SEGS 4                  /* segments seen before spikes are judged */
#define RL_AN_SPIKE_RATIO10 35              /* × 3.5 */
#define RL_AN_SPIKE_SEVERE_RATIO10 60       /* × 6 */
#define RL_AN_SPIKE_SEVERE (500ull << 20)
#define RL_AN_UP_MIN (30ull << 20)          /* bytes sent in 60 minutes */
#define RL_AN_UP_SHARE 45                   /* percent of all bytes */
#define RL_AN_UP_SEVERE (200ull << 20)
#define RL_AN_CONNS 150
#define RL_AN_COOLDOWN 60                   /* minutes between two alerts of a kind for a device */
#define RL_AN_PRIME_SEC (6 * 3600)          /* stored minutes read when the detector starts */

typedef enum { RL_ANOMALY_SPIKE, RL_ANOMALY_UPLOAD, RL_ANOMALY_CONNS, RL_ANOMALY_KINDS } rl_anomaly_kind;

typedef struct {
	rl_anomaly_kind kind;
	uint16_t dev;
	int64_t ts;       /* end of the minute that set it off */
	uint64_t value;   /* spike: bytes in 15 min; upload: bytes sent in 60 min; conns: connections */
	uint32_t ratio10; /* spike: value over the usual 15 minutes, × 10 */
	uint32_t share;   /* upload: percent of the hour's bytes that went up */
	bool severe;
} rl_anomaly;

typedef struct rl_anomaly_state rl_anomaly_state;
typedef void (*rl_anomaly_cb)(const rl_anomaly *a, void *ctx);

rl_anomaly_state *rl_anomaly_new(void);
void rl_anomaly_free(rl_anomaly_state *s);
/* Forgets every device (traffic reset, clock jump, detection switched off). */
void rl_anomaly_reset(rl_anomaly_state *s);
/*
 * One closed minute record. Only internet-class records of real devices count (not the router itself,
 * unknown addresses or the WAN). A second record for a minute adds to it (the minute flushed before a
 * shutdown); records older than the ring are dropped. cb NULL: only learns (priming from stored minutes).
 */
void rl_anomaly_feed(rl_anomaly_state *s, const rl_rec *r, rl_anomaly_cb cb, void *ctx);
/* An alert of kind k for dev went out at ts (read back from the event log): its cooldown applies. */
void rl_anomaly_mark(rl_anomaly_state *s, uint16_t dev, rl_anomaly_kind k, int64_t ts);
/* Heap bytes held. */
size_t rl_anomaly_bytes(const rl_anomaly_state *s);

rl_event_type rl_anomaly_event(rl_anomaly_kind k);
/* The kind of an anomaly event type, or -1. */
int rl_anomaly_kind_of(rl_event_type t);

#endif
```

`openwrt/routelinkd/src/core/anomaly.c`：

```c
#include <stdlib.h>
#include <string.h>

#include "core/anomaly.h"
#include "core/classify.h"
#include "core/util.h"

/* Idle segments folded into the average at most (8 days): it is close to 0 by then. */
#define IDLE_MAX (8 * RL_AN_AVG_SEGS)

typedef struct {
	uint32_t rx[RL_AN_RING], tx[RL_AN_RING]; /* KiB per minute; slot = minute % RL_AN_RING */
	uint32_t last;                           /* newest minute (minutes since the epoch), 0 = none yet */
	uint32_t avg;                            /* KiB per segment, moving average */
	uint32_t alerted[RL_ANOMALY_KINDS];      /* minute of the last alert + 1, 0 = never */
	uint16_t segs;                           /* segments closed (saturating) */
} dev_state;

struct rl_anomaly_state {
	dev_state **devs; /* by device index; NULL until it had internet traffic */
	size_t cap, n;
};

static uint32_t clamp32(uint64_t v)
{
	return v > UINT32_MAX ? UINT32_MAX : (uint32_t)v;
}

static uint32_t kib(uint64_t bytes)
{
	return clamp32((bytes >> 10) + ((bytes & 1023) >= 512));
}

static uint32_t sat_add(uint32_t a, uint32_t b)
{
	return a > UINT32_MAX - b ? UINT32_MAX : a + b;
}

rl_anomaly_state *rl_anomaly_new(void)
{
	rl_anomaly_state *s = calloc(1, sizeof(*s));
	if (!s)
		abort();
	return s;
}

void rl_anomaly_reset(rl_anomaly_state *s)
{
	for (size_t i = 0; i < s->cap; i++)
		free(s->devs[i]);
	free(s->devs);
	s->devs = NULL;
	s->cap = s->n = 0;
}

void rl_anomaly_free(rl_anomaly_state *s)
{
	if (!s)
		return;
	rl_anomaly_reset(s);
	free(s);
}

size_t rl_anomaly_bytes(const rl_anomaly_state *s)
{
	return s->cap * sizeof(dev_state *) + s->n * sizeof(dev_state);
}

static dev_state *get(rl_anomaly_state *s, uint16_t dev)
{
	if (dev >= s->cap) {
		size_t cap = s->cap ? s->cap : 64;
		while (cap <= dev)
			cap *= 2;
		dev_state **p = realloc(s->devs, cap * sizeof(*p));
		if (!p)
			abort();
		memset(p + s->cap, 0, (cap - s->cap) * sizeof(*p));
		s->devs = p;
		s->cap = cap;
	}
	if (!s->devs[dev]) {
		s->devs[dev] = calloc(1, sizeof(dev_state));
		if (!s->devs[dev])
			abort();
		s->n++;
	}
	return s->devs[dev];
}

/* KiB received and sent in the newest `minutes` minutes (ending at d->last). */
static void window(const dev_state *d, uint32_t minutes, uint64_t *rx, uint64_t *tx)
{
	*rx = *tx = 0;
	for (uint32_t i = 0; i < minutes && i < RL_AN_RING; i++) {
		uint32_t slot = (d->last - i) % RL_AN_RING;
		*rx += d->rx[slot];
		*tx += d->tx[slot];
	}
}

/* A running mean for the first RL_AN_AVG_SEGS segments, an exponential average after. */
static void close_segment(dev_state *d, uint32_t kib15)
{
	uint32_t w = d->segs < RL_AN_AVG_SEGS ? d->segs + 1u : RL_AN_AVG_SEGS;
	d->avg = (uint32_t)((int64_t)d->avg + ((int64_t)kib15 - (int64_t)d->avg) / (int64_t)w);
	if (d->segs < UINT16_MAX)
		d->segs++;
}

/* Moves the ring on to minute m (> d->last): ended segments go into the average, skipped minutes are 0. */
static void advance(dev_state *d, uint32_t m)
{
	uint32_t from = d->last / RL_AN_SEG, to = m / RL_AN_SEG;
	if (to > from) {
		uint64_t rx, tx;
		window(d, d->last % RL_AN_SEG + 1, &rx, &tx);
		close_segment(d, clamp32(rx + tx));
		uint32_t idle = to - from - 1;
		for (uint32_t i = 0; i < idle && i < IDLE_MAX; i++)
			close_segment(d, 0);
	}
	for (uint32_t i = 1; i <= m - d->last && i <= RL_AN_RING; i++) {
		uint32_t slot = (d->last + i) % RL_AN_RING;
		d->rx[slot] = d->tx[slot] = 0;
	}
	d->last = m;
}

static bool cooled(const dev_state *d, rl_anomaly_kind k, uint32_t m)
{
	uint32_t at = d->alerted[k];
	return !at || (m + 1 >= at && m + 1 - at >= RL_AN_COOLDOWN);
}

static void report(dev_state *d, const rl_anomaly *a, uint32_t m, rl_anomaly_cb cb, void *ctx)
{
	d->alerted[a->kind] = m + 1;
	cb(a, ctx);
}

static void judge(dev_state *d, const rl_rec *r, uint32_t m, rl_anomaly_cb cb, void *ctx)
{
	int64_t end = ((int64_t)m + 1) * 60;
	uint64_t rx, tx;

	window(d, RL_AN_SEG, &rx, &tx);
	uint64_t b15 = (rx + tx) << 10;
	uint64_t usual = RL_MAX((uint64_t)d->avg << 10, RL_AN_SPIKE_FLOOR);
	if (d->segs >= RL_AN_SPIKE_SEGS && b15 >= RL_AN_SPIKE_MIN && b15 * 10 >= usual * RL_AN_SPIKE_RATIO10 &&
	    cooled(d, RL_ANOMALY_SPIKE, m)) {
		uint32_t ratio10 = clamp32(b15 * 10 / usual);
		rl_anomaly a = { .kind = RL_ANOMALY_SPIKE,
				 .dev = r->dev,
				 .ts = end,
				 .value = b15,
				 .ratio10 = ratio10,
				 .severe = ratio10 >= RL_AN_SPIKE_SEVERE_RATIO10 || b15 >= RL_AN_SPIKE_SEVERE };
		report(d, &a, m, cb, ctx);
	}

	window(d, RL_AN_RING, &rx, &tx);
	uint64_t up = tx << 10, all = (rx + tx) << 10;
	if (up >= RL_AN_UP_MIN && up * 100 >= all * RL_AN_UP_SHARE && cooled(d, RL_ANOMALY_UPLOAD, m)) {
		rl_anomaly a = { .kind = RL_ANOMALY_UPLOAD,
				 .dev = r->dev,
				 .ts = end,
				 .value = up,
				 .share = (uint32_t)(up * 100 / all),
				 .severe = up >= RL_AN_UP_SEVERE };
		report(d, &a, m, cb, ctx);
	}

	if (r->conns >= RL_AN_CONNS && cooled(d, RL_ANOMALY_CONNS, m)) {
		rl_anomaly a = { .kind = RL_ANOMALY_CONNS, .dev = r->dev, .ts = end, .value = r->conns };
		report(d, &a, m, cb, ctx);
	}
}

void rl_anomaly_feed(rl_anomaly_state *s, const rl_rec *r, rl_anomaly_cb cb, void *ctx)
{
	if (r->cls != RL_CLASS_INTERNET || r->dev > RL_DEV_MAX || r->ts < 60)
		return;
	uint32_t m = (uint32_t)(r->ts / 60);
	dev_state *d = get(s, r->dev);
	if (!d->last)
		d->last = m;
	else if (m > d->last)
		advance(d, m);
	else if (d->last - m >= RL_AN_RING)
		return;
	uint32_t slot = m % RL_AN_RING;
	d->rx[slot] = sat_add(d->rx[slot], kib(r->rx));
	d->tx[slot] = sat_add(d->tx[slot], kib(r->tx));
	if (cb && m == d->last)
		judge(d, r, m, cb, ctx);
}

void rl_anomaly_mark(rl_anomaly_state *s, uint16_t dev, rl_anomaly_kind k, int64_t ts)
{
	if (dev > RL_DEV_MAX || k >= RL_ANOMALY_KINDS || ts < 60)
		return;
	dev_state *d = get(s, dev);
	uint32_t at = (uint32_t)(ts / 60);
	if (at > d->alerted[k])
		d->alerted[k] = at;
}

rl_event_type rl_anomaly_event(rl_anomaly_kind k)
{
	switch (k) {
	case RL_ANOMALY_SPIKE:
		return RL_EV_TRAFFIC_SPIKE;
	case RL_ANOMALY_UPLOAD:
		return RL_EV_UPLOAD_HIGH;
	default:
		return RL_EV_CONNS_HIGH;
	}
}

int rl_anomaly_kind_of(rl_event_type t)
{
	switch (t) {
	case RL_EV_TRAFFIC_SPIKE:
		return RL_ANOMALY_SPIKE;
	case RL_EV_UPLOAD_HIGH:
		return RL_ANOMALY_UPLOAD;
	case RL_EV_CONNS_HIGH:
		return RL_ANOMALY_CONNS;
	default:
		return -1;
	}
}
```

- [ ] **Step 4: 确认通过**

Run: `scripts/agent-test.sh test_anomaly`
Expected: 10 行 `ok   …`，ASan/UBSan 无报告，`100% tests passed`。再跑一遍全部：`scripts/agent-test.sh`，全部通过（`-Wall -Wextra -Werror` 下无告警）。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/anomaly.h openwrt/routelinkd/src/core/anomaly.c openwrt/routelinkd/src/tests/test_anomaly.c
git commit -m "feat(agent): per-device traffic anomaly detector"
```

---

### Task 3: 推送种类、订阅和文案（含 Home Assistant）

**Files:**
- Modify: `openwrt/routelinkd/src/core/notify.h`
- Modify: `openwrt/routelinkd/src/core/notify.c`
- Modify: `openwrt/routelinkd/src/core/ha.c:12-13, 363-399`
- Test: `openwrt/routelinkd/src/tests/test_notify.c`、`openwrt/routelinkd/src/tests/test_ha.c:139, 222-245`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `RL_NE_ANOMALY`（`rl_notify_kind` 末尾）、`RL_NS_ANOMALY = 16`、`rl_notify_sub_parse("anomaly")`
  - `rl_notify_event` 新字段：`const char *anomaly;`（`"traffic_spike"` | `"upload_high"` | `"conns_high"`，静态字符串）、`uint64_t value;`、`uint32_t ratio10;`、`uint32_t share;`、`bool severe;`
  - HA 事件 `event_type: "anomaly"`，字段 `anomaly`、`value`、`severe`

文案（单条消息：标题 = 第一行，正文 = 第二行 + 路由器名；多条合并时每条"标题（第二行）"）：

| 种类 | 中文标题 | 英文标题 | 第二行（中 / 英） |
| --- | --- | --- | --- |
| 突增 | `<设备> 15 分钟流量 1.2 GB，约为平时的 8 倍` | `<device> used 1.2 GB in 15 min, about 8 times the usual` | `流量突增` / `Traffic spike` |
| 上行 | `<设备> 1 小时上传 350.0 MB，占 62%` | `<device> uploaded 350.0 MB in an hour (62% of its traffic)` | `持续高上行` / `Sustained upload` |
| 连接 | `<设备> 同时有 180 个连接` | `<device> has 180 connections open` | `并发连接偏高` / `Many connections` |

高危时第二行加 `（高危）` / ` (severe)`。倍数：`ratio10` 整十时写整数，否则一位小数。

- [ ] **Step 1: 写失败的测试**

`test_notify.c`：`main()` 前加，`main()` 里 `T_DONE();` 之前加 `T_RUN(test_anomaly);`：

```c
static void test_anomaly(void)
{
	T_EQ_U64(rl_notify_sub_parse("anomaly"), RL_NS_ANOMALY);
	T_EQ_U64(RL_NS_ANOMALY, 16);
	T_EQ_U64(rl_notify_sub_of(RL_NE_ANOMALY), RL_NS_ANOMALY);
	T_EQ_U64(rl_notify_sub_of(RL_NE_OUTAGE), RL_NS_OUTAGE);

	char title[160], body[512];
	rl_notify_event e = ev(RL_NE_ANOMALY, 0, "小明的电脑");
	e.anomaly = "traffic_spike";
	e.value = 1288490189; /* 1.2 GiB */
	e.ratio10 = 80;
	e.severe = true;
	rl_notify_format(&e, 1, "家里", true, title, sizeof(title), body, sizeof(body));
	T_EQ_STR(title, "小明的电脑 15 分钟流量 1.2 GB，约为平时的 8 倍");
	T_EQ_STR(body, "流量突增（高危）\n家里");

	e = ev(RL_NE_ANOMALY, 0, "Desk-PC");
	e.anomaly = "traffic_spike";
	e.value = 1288490189;
	e.ratio10 = 53;
	rl_notify_format(&e, 1, "Home", false, title, sizeof(title), body, sizeof(body));
	T_EQ_STR(title, "Desk-PC used 1.2 GB in 15 min, about 5.3 times the usual");
	T_EQ_STR(body, "Traffic spike\nHome");

	e = ev(RL_NE_ANOMALY, 0, "NAS");
	e.anomaly = "upload_high";
	e.value = 350ull << 20;
	e.share = 62;
	rl_notify_format(&e, 1, "", true, title, sizeof(title), body, sizeof(body));
	T_EQ_STR(title, "NAS 1 小时上传 350.0 MB，占 62%");
	T_EQ_STR(body, "持续高上行");
	rl_notify_format(&e, 1, "", false, title, sizeof(title), body, sizeof(body));
	T_EQ_STR(title, "NAS uploaded 350.0 MB in an hour (62% of its traffic)");

	e = ev(RL_NE_ANOMALY, 0, "Switch");
	e.anomaly = "conns_high";
	e.value = 180;
	rl_notify_format(&e, 1, "", true, title, sizeof(title), body, sizeof(body));
	T_EQ_STR(title, "Switch 同时有 180 个连接");
	T_EQ_STR(body, "并发连接偏高");
	e.severe = true;
	rl_notify_format(&e, 1, "", false, title, sizeof(title), body, sizeof(body));
	T_EQ_STR(title, "Switch has 180 connections open");
	T_EQ_STR(body, "Many connections (severe)");
}
```

`test_ha.c`：第 139 行 `T_EQ_I64(json_object_array_length(types), 6);` 改成 `7`；`test_events()` 末尾（最后一个 `free(j);` 之后）加：

```c
	ev = (rl_notify_event){ .kind = RL_NE_ANOMALY, .ts = 7, .anomaly = "conns_high", .value = 180 };
	j = rl_ha_event_json(&ev);
	T_EQ_STR(j, "{\"event_type\":\"anomaly\",\"ts\":7,\"anomaly\":\"conns_high\",\"value\":180,\"severe\":false}");
	free(j);
```

- [ ] **Step 2: 确认失败**

Run: `scripts/agent-test.sh "test_notify|test_ha"`
Expected: 编译失败，`RL_NE_ANOMALY` / `RL_NS_ANOMALY` 未声明。

- [ ] **Step 3: 实现**

`notify.h`：`rl_notify_kind` 里 `RL_NE_OUTAGE, …` 之后加

```c
	RL_NE_ANOMALY, /* unusual traffic of a device: anomaly, value, ratio10 / share, severe */
```

`rl_notify_event` 里 `const char *cause; …` 之后加

```c
	const char *anomaly; /* anomaly: "traffic_spike" | "upload_high" | "conns_high" */
	uint64_t value;      /* anomaly: bytes, or connections for conns_high */
	uint32_t ratio10;    /* traffic_spike: × the usual 15 minutes, times 10 */
	uint32_t share;      /* upload_high: percent of the hour's traffic that went up */
	bool severe;         /* anomaly */
```

订阅枚举改成：

```c
enum { RL_NS_DEVICE_NEW = 1, RL_NS_DEVICE_WATCH = 2, RL_NS_QUOTA = 4, RL_NS_OUTAGE = 8, RL_NS_ANOMALY = 16 };
```

`notify.c`：`rl_notify_sub_parse` 里 `outage` 那一段之后加

```c
	if (strcmp(s, "anomaly") == 0)
		return RL_NS_ANOMALY;
```

`rl_notify_sub_of` 的 `default:` 之前加

```c
	case RL_NE_ANOMALY:
		return RL_NS_ANOMALY;
```

`cause_text` 之后加：

```c
/* "8" or "5.3" from a ratio times 10. */
static void ratio_text(uint32_t r10, char *out, size_t size)
{
	if (r10 % 10)
		snprintf(out, size, "%" PRIu32 ".%" PRIu32, r10 / 10, r10 % 10);
	else
		snprintf(out, size, "%" PRIu32, r10 / 10);
}

static void describe_anomaly(const rl_notify_event *e, bool zh, const char *who, char *head, size_t hs, char *detail,
			     size_t ds)
{
	char amount[24], ratio[24];
	const char *kind = e->anomaly ? e->anomaly : "";
	const char *severe = e->severe ? (zh ? "（高危）" : " (severe)") : "";
	if (strcmp(kind, "conns_high") == 0) {
		snprintf(head, hs, zh ? "%s 同时有 %" PRIu64 " 个连接" : "%s has %" PRIu64 " connections open", who, e->value);
		snprintf(detail, ds, "%s%s", zh ? "并发连接偏高" : "Many connections", severe);
		return;
	}
	human_bytes(e->value, amount, sizeof(amount));
	if (strcmp(kind, "upload_high") == 0) {
		snprintf(head, hs, zh ? "%s 1 小时上传 %s，占 %" PRIu32 "%%" : "%s uploaded %s in an hour (%" PRIu32 "%% of its traffic)",
			 who, amount, e->share);
		snprintf(detail, ds, "%s%s", zh ? "持续高上行" : "Sustained upload", severe);
		return;
	}
	ratio_text(e->ratio10, ratio, sizeof(ratio));
	snprintf(head, hs, zh ? "%s 15 分钟流量 %s，约为平时的 %s 倍" : "%s used %s in 15 min, about %s times the usual", who,
		 amount, ratio);
	snprintf(detail, ds, "%s%s", zh ? "流量突增" : "Traffic spike", severe);
}
```

`describe()` 的 `switch` 里 `case RL_NE_OUTAGE: … break;` 之后加（`-Wswitch` 要求每个枚举值都有分支）：

```c
	case RL_NE_ANOMALY:
		describe_anomaly(e, zh, who, head, hs, detail, ds);
		break;
```

`ha.c`：`EVENT_TYPES` 改成

```c
static const char *const EVENT_TYPES[] = { "device_new", "device_arrive", "device_leave",
					   "quota_warn", "quota_exceeded", "outage", "anomaly" };
```

`rl_ha_event_json` 的 `kinds` 表加 `[RL_NE_ANOMALY] = "anomaly",`；`switch` 里 `case RL_NE_OUTAGE: … break;` 之后加：

```c
	case RL_NE_ANOMALY:
		if (ev->anomaly)
			add_str(o, "anomaly", ev->anomaly);
		json_object_object_add(o, "value", json_object_new_int64((int64_t)ev->value));
		json_object_object_add(o, "severe", json_object_new_boolean(ev->severe));
		break;
```

- [ ] **Step 4: 确认通过**

Run: `scripts/agent-test.sh "test_notify|test_ha"`，再 `scripts/agent-test.sh`
Expected: 全部 `ok`，`100% tests passed`。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/notify.h openwrt/routelinkd/src/core/notify.c openwrt/routelinkd/src/core/ha.c openwrt/routelinkd/src/tests/test_notify.c openwrt/routelinkd/src/tests/test_ha.c
git commit -m "feat(agent): push and Home Assistant notices for unusual traffic"
```

---

### Task 4: 守护进程接线、ubus 输出和插件集成测试

**Files:**
- Modify: `openwrt/routelinkd/src/sys/config.h`（`rl_config`）、`openwrt/routelinkd/src/sys/config.c:13-48, 163-168`
- Modify: `openwrt/routelinkd/src/sys/daemon.h`（include、`rl_daemon` 字段）
- Modify: `openwrt/routelinkd/src/sys/daemon.c`（新分区放在 `device_new()` 之后；`handle_time_jump`、`on_close`、`rl_daemon_reset`、`rl_daemon_init`、`rl_daemon_reload`、`rl_daemon_shutdown`）
- Modify: `openwrt/routelinkd/src/sys/api.c:18, 120-136, 484-491`
- Modify: `openwrt/routelinkd/files/routelink.config`
- Create: `test/agent/anomaly.agent.ts`

**Interfaces:**
- Consumes: Task 1–3 的全部符号。
- Produces（ubus，App 和 LuCI 依赖）：
  - `info.capabilities` 含 `"anomaly"`；`info.modules` 在 `rl_daemon_traffic_on(D) && D->cfg.anomaly` 时含 `"anomaly"`。
  - `events` 里 `type` 为 `traffic_spike` / `upload_high` / `conns_high` 的条目总有 `value`（u64）和 `severe`（布尔）；`types` 过滤接受这三个名字。
  - UCI `routelink.main.anomaly`（`rl_config.anomaly`，默认 true）。

sys 代码没有 host 单测（`RL_TESTS` 只编 core），这一任务的测试是插件测试路由器上的集成测试；它先写、先跑出失败。

- [ ] **Step 1: 写集成测试**

`test/agent/anomaly.agent.ts`：

```ts
/**
 * Plugin 1.2.0: traffic anomalies against the traffic lab.
 *
 * - The lab client holds 160 connections to the lab server's hold port: a `conns_high` event (value ≥ 150,
 *   not severe) follows within a few minutes, and a webhook channel subscribed to `anomaly` gets the notice.
 * - The client uploads more than it downloaded in the last hour (at least 40 MiB): an `upload_high` event.
 * Spikes need an hour of history first; core/anomaly's unit tests cover them.
 * A device is alerted once an hour per kind: a run within an hour of an earlier one only checks the event
 * that is still cooling down.
 *
 * Needs the plugin test router with the plugin installed and the traffic lab. Another router instance
 * (RL_AGENT_NAME / RL_AGENT_NET / RL_AGENT_PORT in the scripts): set ROUTER_URL, ROUTER_CONTAINER,
 * LAB_CLIENT, LAB_SERVER and LAB_SERVER_IP.
 */
import { execFileSync } from 'node:child_process';

import { nodeHttpClient } from '../../src/api/http/node';
import { UbusSession } from '../../src/api/ubus/session';
import { answeredProbes, waitForProbes } from './lab-probes';

const ROUTER_URL = process.env.ROUTER_URL ?? 'http://127.0.0.1:18280';
const ROUTER = process.env.ROUTER_CONTAINER ?? 'routelink-agent-owrt';
const CLIENT = process.env.LAB_CLIENT ?? 'routelink-lab-client';
const SERVER = process.env.LAB_SERVER ?? 'routelink-lab-server';
const SERVER_IP = process.env.LAB_SERVER_IP ?? '172.41.0.10';
const RUN = Date.now().toString(36);
const MIB = 1024 * 1024;

const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const sh = (container: string, cmd: string) =>
  execFileSync('docker', ['exec', container, 'sh', '-c', cmd], { env, encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

const session = new UbusSession(
  { http: nodeHttpClient, baseUrl: ROUTER_URL },
  { username: 'root', password: process.env.ROUTER_PASSWORD ?? 'routelink-test' },
);
const call = <T>(method: string, params?: Record<string, unknown>) => session.call<T>('routelink', method, params);
const uci = (cmds: string) => sh(ROUTER, `${cmds}; uci commit routelink; reload_config`);

interface AgentEvent {
  ts: number;
  type: string;
  mac?: string;
  value?: number;
  severe?: boolean;
}
interface Hook {
  path: string;
  type: string;
  body: string;
}

/** Polls fn every second until it returns something, at most `seconds`. */
async function waitFor<T>(what: string, seconds: number, fn: () => Promise<T | undefined> | T | undefined): Promise<T> {
  for (let i = 0; i < seconds; i++) {
    const v = await fn();
    if (v !== undefined) return v;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** What the lab server's webhook receiver got for this run's channel. */
const hooks = (): Hook[] =>
  (JSON.parse(sh(SERVER, 'wget -qO- http://127.0.0.1:8080/hook')) as Hook[]).filter((h) =>
    h.path.includes(`anom-${RUN}`),
  );

let mac = '';
let supported = false;
let savedTargets = '';

const anomalies = async (type: string, from: number) =>
  (await call<{ events: AgentEvent[] }>('events', { start: from, end: now() + 1, types: [type], mac })).events;

beforeAll(async () => {
  mac = sh(CLIENT, 'cat /sys/class/net/eth0/address').toUpperCase();
  const info = await call<{ capabilities: string[]; modules: string[] }>('info');
  supported = info.capabilities.includes('anomaly');
  if (!supported) return;
  expect(info.modules).toContain('anomaly'); // on by default
  // the device must be known to the daemon
  sh(CLIENT, `curl -s -o /dev/null http://${SERVER_IP}:8080/1000`);
  // push messages wait while the daemon sees an outage: probe the lab server (see control.agent.ts)
  savedTargets = sh(ROUTER, 'uci -q get routelink.probe.target || true');
  const from = now() - 600;
  const before = await answeredProbes(call, SERVER_IP, from);
  uci(
    `uci -q delete routelink.rlanom; uci set routelink.rlanom=notify; uci set routelink.rlanom.type=webhook; ` +
      `uci set routelink.rlanom.enabled=1; uci set routelink.rlanom.url=http://${SERVER_IP}:8080/hook/anom-${RUN}; ` +
      `uci add_list routelink.rlanom.events=anomaly; ` +
      `uci set routelink.probe=probe; uci -q delete routelink.probe.target; uci add_list routelink.probe.target=${SERVER_IP}`,
  );
  await waitForProbes(call, SERVER_IP, from, before + 1);
});

afterAll(() => {
  if (!supported) return;
  sh(CLIENT, 'pkill -f /tmp/rl-hold.py; true');
  const restore = savedTargets
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `uci add_list routelink.probe.target=${t}; `)
    .join('');
  uci(`uci -q delete routelink.rlanom; uci -q delete routelink.probe.target; ${restore}true`);
});

describe('traffic anomalies', () => {
  it('lists anomaly events with a value and a severity', async () => {
    if (!supported) return console.warn('skipped: this plugin build has no anomaly detection');
    const r = await call<{ count: number; events: AgentEvent[] }>('events', {
      start: now() - 86_400,
      end: now() + 1,
      types: ['traffic_spike', 'upload_high', 'conns_high'],
    });
    expect(r.count).toBeGreaterThanOrEqual(0);
    for (const e of r.events) {
      expect(typeof e.value).toBe('number');
      expect(typeof e.severe).toBe('boolean');
    }
  });

  it('flags 160 open connections and pushes the notice', async () => {
    if (!supported) return;
    const earlier = await anomalies('conns_high', now() - 3600);
    if (earlier.length) {
      expect(earlier[0].value).toBeGreaterThanOrEqual(150);
      expect(earlier[0].severe).toBe(false);
      return console.warn('conns_high is cooling down from an earlier run: checked that event only');
    }
    const started = now();
    sh(
      CLIENT,
      `cat > /tmp/rl-hold.py <<'EOF'
import socket, time
socks = [socket.create_connection(('${SERVER_IP}', 9000)) for _ in range(160)]
print('holding', len(socks), flush=True)
time.sleep(600)
EOF
nohup python3 /tmp/rl-hold.py >/tmp/rl-hold.log 2>&1 &`,
    );
    // sampled every 30 s, judged when the minute closes
    const [e] = await waitFor('a conns_high event', 240, async () => {
      const got = await anomalies('conns_high', started - 60);
      return got.length ? got : undefined;
    });
    expect(e.value).toBeGreaterThanOrEqual(150);
    expect(e.severe).toBe(false);
    // the batch goes a minute after its first event
    const sent = await waitFor('the anomaly notice', 150, () => {
      const got = hooks().filter((h) => /connections open|个连接/.test(h.body));
      return got.length ? got : undefined;
    });
    const count = Number(/(\d+) ?(?:connections open|个连接)/.exec(sent[0].body)?.[1]);
    expect(count).toBeGreaterThanOrEqual(150);
    sh(CLIENT, 'pkill -f /tmp/rl-hold.py; true');
  });

  it('flags a large upload', async () => {
    if (!supported) return;
    if (!(await anomalies('upload_high', now() - 3600)).length) {
      // more than the client downloaded in the last hour, so that the upload is most of its traffic
      const s = await call<{ devices: { mac: string; rx: number; tx: number }[] }>('summary', {
        start: now() - 3600,
        end: now() + 60,
        class: 'internet',
      });
      const rx = s.devices.find((d) => d.mac === mac)?.rx ?? 0;
      const bytes = Math.max(40 * MIB, rx + 8 * MIB);
      sh(
        CLIENT,
        `head -c ${bytes} /dev/zero | curl -s -m 120 -o /dev/null -X POST --data-binary @- http://${SERVER_IP}:8080/`,
      );
    }
    const [e] = await waitFor('an upload_high event', 240, async () => {
      const got = await anomalies('upload_high', now() - 3600);
      return got.length ? got : undefined;
    });
    expect(e.value).toBeGreaterThanOrEqual(30 * MIB);
    expect(e.severe).toBe(e.value! >= 200 * MIB);
  });
});
```

- [ ] **Step 2: 用旧插件跑一遍，确认失败**

私有实例（不要动共用的 `routelink-agent`）：

```bash
export RL_AGENT_NAME=rl-g RL_AGENT_NET=60 RL_AGENT_PORT=18680
scripts/agent-router.sh up
scripts/agent-build.sh && scripts/agent-dev-install.sh
scripts/traffic-lab.sh up
ROUTER_URL=http://127.0.0.1:18680 ROUTER_CONTAINER=rl-g-owrt LAB_CLIENT=rl-g-lab-client LAB_SERVER=rl-g-lab-server LAB_SERVER_IP=172.61.0.10 \
  npx jest -c jest.agent.config.js test/agent/anomaly.agent.ts
```

Expected: 三个用例都打印 `skipped: this plugin build has no anomaly detection` 并"通过"——这就是当前的失败信号（`capabilities` 里没有 `anomaly`）。把这一点记进执行记录。

- [ ] **Step 3: 配置项**

`sys/config.h` 的 `rl_config` 里 `bool wifi; …` 之后加：

```c
	bool anomaly; /* traffic anomaly detection (gateway role), main.anomaly */
```

`sys/config.c`：`rl_config_defaults` 里 `c->wifi = true;` 之后加 `c->anomaly = true;`；`rl_config_load` 里 `c->wifi = get_bool(ctx, m, "wifi", c->wifi);` 之后加：

```c
		c->anomaly = get_bool(ctx, m, "anomaly", c->anomaly);
```

`files/routelink.config` 的 `config routelink 'main'` 里 `option wifi '1'` 之后加：

```
	# flag unusual traffic per device: far more than usual in 15 minutes, an hour of heavy upload, 150 or
	# more connections (events; push channels subscribe with list events 'anomaly')
	option anomaly '1'
```

同一文件推送渠道说明那一行改成：

```
# events device_new | device_watch | quota | outage | anomaly (unusual traffic, not subscribed by default):
```

- [ ] **Step 4: 守护进程**

`sys/daemon.h`：`#include "core/agg.h"` 之前加 `#include "core/anomaly.h"`；`rl_daemon` 里 `rl_notifier *notifier;` 之前加：

```c
	rl_anomaly_state *anomaly; /* traffic anomalies (gateway role) */
	bool anomaly_primed;       /* fed with the stored minutes since the last reset */
```

`sys/daemon.c`：`device_new()` 之后、`/* ---- presence ---- */` 之前加新分区：

```c
/* ---- traffic anomalies (gateway role) ---- */

/* Runs on the gateway (an access point sees no full internet traffic) once the clock is trusted. */
static bool anomaly_on(const rl_daemon *d)
{
	return d->cfg.anomaly && d->role.gateway && d->synced;
}

/* Forgets the detector's state; the next closed minute primes it again from what is stored. */
static void anomaly_reset(rl_daemon *d)
{
	rl_anomaly_reset(d->anomaly);
	d->anomaly_primed = false;
}

static void on_anomaly(const rl_anomaly *x, void *ctx)
{
	rl_daemon *d = ctx;
	rl_event_type type = rl_anomaly_event(x->kind);
	event(d, type, x->dev, rl_event_pack(x->value, x->severe));
	rl_device *dev = rl_devtab_by_idx(d->devs, x->dev);
	if (!dev)
		return;
	char mac[RL_MAC_STRLEN];
	rl_mac_format(&dev->mac, mac);
	syslog(LOG_NOTICE, "%s: %s, %llu%s", mac, rl_event_name(type), (unsigned long long)x->value,
	       x->severe ? " (severe)" : "");
	rl_notify_event n = { .kind = RL_NE_ANOMALY,
			      .ts = rl_daemon_now(),
			      .anomaly = rl_event_name(type),
			      .value = x->value,
			      .ratio10 = x->ratio10,
			      .share = x->share,
			      .severe = x->severe };
	rl_daemon_describe(d, &dev->mac, &n);
	rl_daemon_notify(d, &n);
}

static bool prime_rec(const rl_rec *r, void *ctx)
{
	rl_anomaly_feed(ctx, r, NULL, NULL);
	return true;
}

/*
 * The detector starts from the stored minutes of the last RL_AN_PRIME_SEC (a restart keeps the usual amounts
 * and needs no hour of history again) and the alerts of the last hour (a restart does not repeat them).
 */
static void prime_anomaly(rl_daemon *d)
{
	const size_t cap = 1024;
	int64_t now = rl_daemon_now();
	rl_anomaly_reset(d->anomaly);
	d->anomaly_primed = true;
	rl_store_scan(d->store, RL_TIER_MINUTE, now - RL_AN_PRIME_SEC, now, prime_rec, d->anomaly);
	rl_event *ev = malloc(cap * sizeof(*ev));
	if (!ev)
		abort();
	size_t n, total;
	uint32_t mask = 1u << RL_EV_TRAFFIC_SPIKE | 1u << RL_EV_UPLOAD_HIGH | 1u << RL_EV_CONNS_HIGH;
	rl_events_scan(d->events, now - RL_AN_COOLDOWN * 60, now + 1, mask, -1, 0, cap, ev, &n, &total);
	for (size_t i = 0; i < n; i++) {
		int k = rl_anomaly_kind_of((rl_event_type)ev[i].type);
		if (k >= 0 && ev[i].dev != RL_EV_NO_DEV)
			rl_anomaly_mark(d->anomaly, ev[i].dev, (rl_anomaly_kind)k, ev[i].ts);
	}
	free(ev);
}
```

`handle_time_jump()` 里 `rl_devtab_home_reset(d->devs);` 之后加：

```c
	anomaly_reset(d); /* minutes before and after the jump do not line up */
```

`on_close()` 整个换成：

```c
static void on_close(rl_tier tier, const rl_rec *r, void *ctx)
{
	rl_daemon *d = ctx;
	bool detect = tier == RL_TIER_MINUTE && anomaly_on(d);
	if (detect && !d->anomaly_primed)
		prime_anomaly(d); /* before this minute is stored: it is fed below */
	rl_store_append(d->store, tier, r);
	if (detect)
		rl_anomaly_feed(d->anomaly, r, on_anomaly, d);
}
```

`rl_daemon_reset()` 的 `if (scope & RL_RESET_TRAFFIC) {` 块里 `rl_agg_reset(d->agg);` 之后加 `anomaly_reset(d);`。

`rl_daemon_init()` 里 `d->agg = rl_agg_new(on_close, d);` 之后加 `d->anomaly = rl_anomaly_new();`。

`rl_daemon_reload()`：数据目录改变的分支里 `rl_agg_reset(d->agg);` 之后加 `anomaly_reset(d);`；`compute_limits(d);` 之后加：

```c
	if (!d->cfg.anomaly)
		anomaly_reset(d); /* switched off: free its state; switched on again it primes from the store */
```

`rl_daemon_shutdown()` 里 `rl_agg_free(d->agg);` 之后加 `rl_anomaly_free(d->anomaly);`。

- [ ] **Step 5: ubus 输出**

`sys/api.c` 顶部的 `CAPABILITIES`（F 把它排成了两行）在 `"wan_addresses"` 之后加 `"anomaly"`：

```c
static const char *const CAPABILITIES[] = { "traffic", "wifi",   "latency", "speedtest", "limits",        "quotas",
					    "dns",     "notify", "mqtt",    "wan_addresses", "anomaly" };
```

（对齐方式按仓库的 clang-format 走，内容是这 11 项、这个顺序。）

`m_info` 的 `modules` 数组里 `if (D->cfg.mqtt) …` 之前加：

```c
	if (rl_daemon_traffic_on(D) && D->cfg.anomaly)
		blobmsg_add_string(&b, NULL, "anomaly");
```

`m_events` 的循环里

```c
		if (out[i].a)
			blobmsg_add_u64(&b, "value", (uint64_t)out[i].a);
```

换成：

```c
		if (rl_event_graded((rl_event_type)out[i].type)) {
			/* anomalies: the amount and whether it is severe, never the packed bits */
			blobmsg_add_u64(&b, "value", rl_event_value(out[i].a));
			blobmsg_add_u8(&b, "severe", rl_event_severe(out[i].a));
		} else if (out[i].a) {
			blobmsg_add_u64(&b, "value", (uint64_t)out[i].a);
		}
```

（ACL 不用改：`info`、`events` 早已在 read 列表，订阅写的是 UCI `routelink`，write 里也有。）

- [ ] **Step 6: 编译、安装、跑集成测试**

```bash
scripts/agent-test.sh
scripts/agent-build.sh && scripts/agent-dev-install.sh
MSYS_NO_PATHCONV=1 docker exec rl-g-owrt ubus call routelink info | grep -c '"anomaly"'
ROUTER_URL=http://127.0.0.1:18680 ROUTER_CONTAINER=rl-g-owrt LAB_CLIENT=rl-g-lab-client LAB_SERVER=rl-g-lab-server LAB_SERVER_IP=172.61.0.10 \
  npx jest -c jest.agent.config.js test/agent/anomaly.agent.ts
```

Expected: 单测全过；SDK 编译无告警（`-Werror`）；`grep -c` 输出 `2`（capabilities 和 modules 各一次）；三个用例 PASS，且没有 `skipped` 警告。再跑一遍 `npx jest -c jest.agent.config.js test/agent/control.agent.ts`，原有推送测试不受影响。完成后 `scripts/traffic-lab.sh down && scripts/agent-router.sh down`（仍带着上面的 `RL_AGENT_*` 环境变量）。

- [ ] **Step 7: 提交**

```bash
git add openwrt/routelinkd/src/sys openwrt/routelinkd/files/routelink.config test/agent/anomaly.agent.ts
git commit -m "feat(agent): detect unusual traffic per device and report it over ubus"
```

---

### Task 5: LuCI：检测开关和订阅项

**Files:**
- Modify: `openwrt/luci-app-routelink/htdocs/luci-static/resources/view/routelink/notify.js:21-26, 179-181`
- Modify: `openwrt/luci-app-routelink/htdocs/luci-static/resources/view/routelink/settings.js:63-66`
- Modify: `openwrt/luci-app-routelink/po/templates/routelink.pot`（生成）
- Modify: `openwrt/luci-app-routelink/po/zh_Hans/routelink.po`

**Interfaces:**
- Consumes: Task 4 的 UCI `main.anomaly` 和订阅名 `anomaly`。
- Produces: 无（界面）。

- [ ] **Step 1: 推送页订阅项**

`notify.js` 的 `EVENTS` 换成：

```js
var EVENTS = [
	[ 'device_new', _('New devices') ],
	[ 'device_watch', _('Watched devices come and go') ],
	[ 'quota', _('Quotas at 80 % and used up') ],
	[ 'outage', _('Internet outages (sent when it is back)') ],
	[ 'anomaly', _('Unusual traffic: spikes, heavy upload, many connections') ]
];
/* what a new channel subscribes to: unusual traffic is opt-in */
var DEFAULT_EVENTS = [ 'device_new', 'device_watch', 'quota', 'outage' ];
```

`o = s.option(form.MultiValue, 'events', _('Events'));` 之后那一行 `o.default = EVENTS.map(…).join(' ');` 换成：

```js
		o.default = DEFAULT_EVENTS.join(' ');
```

- [ ] **Step 2: 设置页开关**

`settings.js` 的 `wifi` 选项（`o.default = '1'; o.rmempty = false;` 两行）之后加：

```js
		o = s.option(form.Flag, 'anomaly', _('Unusual traffic detection'),
			_('Records when a device uses far more than usual in 15 minutes, uploads a lot for an hour or keeps 150 or more connections open. Only push channels that subscribe to unusual traffic get a message.'));
		o.default = '1';
		o.rmempty = false;
```

- [ ] **Step 3: 翻译**

```bash
node scripts/luci-i18n-scan.js
git diff --stat openwrt/luci-app-routelink/po/templates/routelink.pot
```

Expected: `.pot` 多出 3 个 msgid（行号变动的引用也会更新）。在 `po/zh_Hans/routelink.po` 里按 msgid 的字母顺序插入：

```
msgid "Records when a device uses far more than usual in 15 minutes, uploads a lot for an hour or keeps 150 or more connections open. Only push channels that subscribe to unusual traffic get a message."
msgstr "记录设备 15 分钟内流量远超平时、1 小时内持续大量上传，或同时保持 150 个以上连接的情况。只有订阅了流量异常的推送渠道才会收到消息。"

msgid "Unusual traffic detection"
msgstr "流量异常检测"

msgid "Unusual traffic: spikes, heavy upload, many connections"
msgstr "流量异常：突增、持续高上行、连接数过多"
```

- [ ] **Step 4: 在测试路由器上看一眼**

```bash
export RL_AGENT_NAME=rl-g RL_AGENT_NET=60 RL_AGENT_PORT=18680
scripts/agent-router.sh up && scripts/agent-build.sh && scripts/agent-dev-install.sh
```

打开 `http://127.0.0.1:18680/cgi-bin/luci/admin/services/routelink/settings`（root / routelink-test）："常规"里有"流量异常检测"且默认勾选；推送页新增渠道时"流量异常"默认不勾，勾上保存后 `docker exec rl-g-owrt uci show routelink | grep anomaly` 看到 `events='… anomaly'`。看完 `scripts/agent-router.sh down`。

- [ ] **Step 5: 提交**

```bash
git add openwrt/luci-app-routelink
git commit -m "feat(luci): unusual traffic detection switch and push subscription"
```

---

### Task 6: App 服务层：事件类型、解析和推送订阅

**Files:**
- Modify: `src/api/services/agent.ts:13, 143-163, 292-305`
- Modify: `src/api/services/agent-rules.ts:65-66`
- Modify: `src/i18n/locales/en/control.json:159-165`、`src/i18n/locales/zh-CN/control.json:159-165`
- Test: `src/api/services/agent.test.ts`、`src/api/services/agent-rules.test.ts`

**Interfaces:**
- Consumes: Task 4 的 ubus 输出。
- Produces:
  - `AgentEventType` 新成员 `'traffic_spike' | 'upload_high' | 'conns_high'`；`AgentModule` 加 `'anomaly'`
  - `AgentEvent.severe?: boolean`（只有异常事件有；E 已加的话沿用）
  - `NOTIFY_EVENTS = ['device_new', 'device_watch', 'quota', 'outage', 'anomaly'] as const`
  - `notifyEventsFor(capabilities: readonly string[]): NotifyEvent[]`

- [ ] **Step 1: 写失败的测试**

（**E 未合入时**才加这一段；E 合入后 `agent.test.ts` 里已有它的 `severe` 解析用例，跳过。）`agent.test.ts`：import 列表加 `parseEvents`；`describe('parsing odd responses', …)` 里加：

```ts
  it('reads the severity of anomaly events (plugin 1.2.0)', () => {
    expect(
      parseEvents({
        count: 2,
        events: [
          { ts: 10, type: 'traffic_spike', mac: 'aa:bb:cc:00:11:22', value: 1_288_490_189, severe: true },
          { ts: 5, type: 'wan_up' },
        ],
      }),
    ).toEqual({
      count: 2,
      events: [
        { ts: 10, type: 'traffic_spike', mac: 'AA:BB:CC:00:11:22', value: 1_288_490_189, severe: true },
        { ts: 5, type: 'wan_up' },
      ],
    });
  });
```

`agent-rules.test.ts`：import 列表加 `notifyEventsFor`；文件末尾加：

```ts
describe('push events', () => {
  it('offers unusual traffic only where the plugin detects it', () => {
    expect(notifyEventsFor(['notify'])).toEqual(['device_new', 'device_watch', 'quota', 'outage']);
    expect(notifyEventsFor(['notify', 'anomaly'])).toEqual(['device_new', 'device_watch', 'quota', 'outage', 'anomaly']);
  });

  it('keeps an anomaly subscription when reading and writing a channel', () => {
    const r = parseRules({ ch: sec('ch', 'notify', 0, { type: 'bark', token: 'k', events: ['anomaly', 'nope', 'quota'] }) });
    expect(r.channels[0].events).toEqual(['anomaly', 'quota']);
    expect(channelChanges(r.channels[0])[0]).toMatchObject({
      params: { section: 'ch', values: { events: ['anomaly', 'quota'] } },
    });
  });
});
```

- [ ] **Step 2: 确认失败**

Run: `npx jest src/api/services/agent.test.ts src/api/services/agent-rules.test.ts`
Expected: FAIL：`notifyEventsFor is not a function`；频道的 `events` 里丢了 `'anomaly'`；（E 未合入时）解析结果缺 `severe: true`。

- [ ] **Step 3: 实现**

`agent.ts`：`AgentModule` 改成

```ts
export type AgentModule = 'traffic' | 'wifi' | 'latency' | 'speedtest' | 'limits' | 'quotas' | 'dns' | 'notify' | 'anomaly';
```

`AgentEventType` 里 F 加的 `| 'wan_address'` 之后追加：

```ts
  /** Plugin 1.2.0 anomalies (capability `anomaly`): value = bytes in the last 15 min, severe */
  | 'traffic_spike'
  /** value = bytes sent in the last 60 min, severe */
  | 'upload_high'
  /** value = concurrent connections */
  | 'conns_high';
```

（把 F 那一行末尾的 `;` 去掉，分号留在 `'conns_high'` 之后。）

**E 未合入时**，`AgentEvent` 改成下面这样（E 合入后已经是这样，跳过这一段和下面 `parseEvents` 的一行）：

```ts
export interface AgentEvent {
  ts: number;
  type: AgentEventType | string;
  mac?: string;
  value?: number;
  /** Anomaly events only: the plugin rates it severe. */
  severe?: boolean;
}
```

`parseEvents` 的映射里 `value: …` 之后加：

```ts
      severe: x.severe === undefined ? undefined : bool(x.severe),
```

`agent-rules.ts`：

```ts
export const NOTIFY_EVENTS = ['device_new', 'device_watch', 'quota', 'outage', 'anomaly'] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

/** The events a plugin build can push: unusual traffic needs plugin 1.2.0 (capability `anomaly`). */
export function notifyEventsFor(capabilities: readonly string[]): NotifyEvent[] {
  return NOTIFY_EVENTS.filter((e) => e !== 'anomaly' || capabilities.includes('anomaly'));
}
```

`NOTIFY_EVENTS` 多了一项，渠道页的 `t(\`control:notify.events.${e}\`)` 需要对应的键，否则 typecheck 失败。`en/control.json` 的 `notify.events` 里 `"outage": …` 之后（前一行补逗号）加：

```json
      "anomaly": "Unusual traffic (spikes, heavy upload, many connections)"
```

`zh-CN/control.json` 同一位置：

```json
      "anomaly": "流量异常（突增、持续高上行、连接数过多）"
```

- [ ] **Step 4: 确认通过**

Run: `npx jest src/api/services/agent.test.ts src/api/services/agent-rules.test.ts src/i18n`，再 `npm run typecheck`
Expected: PASS；typecheck 无错。

- [ ] **Step 5: 提交**

```bash
git add src/api/services/agent.ts src/api/services/agent.test.ts src/api/services/agent-rules.ts src/api/services/agent-rules.test.ts src/i18n/locales/en/control.json src/i18n/locales/zh-CN/control.json
git commit -m "feat(app): plugin anomaly event types and the unusual-traffic push subscription"
```

---

### Task 7: 演示路由器：能力和一次流量突增

**Files:**
- Modify: `src/api/connection/demo/agent.ts:35, 360-366, 368-391, 393-407, 466-479`
- Create: `src/api/connection/demo/anomaly.contract.test.ts`

**Interfaces:**
- Consumes: Task 6 的类型。Task 8 的 `ANOMALY_TYPES`（测试里直接写三个名字，不依赖 Task 8）。
- Produces: 演示插件 `capabilities` / `modules` 含 `anomaly`；`events` 接受三种类型；`Desk-PC` 昨晚 21:40（演示时区）一次高危 `traffic_spike`，`value = 1_288_490_189`。

- [ ] **Step 1: 写失败的契约测试**

`src/api/connection/demo/anomaly.contract.test.ts`：

```ts
/**
 * Contract for plugin 1.2.0's traffic anomalies: the demo router reports the module and one severe traffic
 * spike of the desktop yesterday evening. Add each new service call here.
 */
import { agentEvents, getAgentDevices, getAgentStatus } from '../../services/agent';
import { DemoConnection } from './connection';

const NOW = 1_800_000_000_000;
const now = NOW / 1000;
const demo = () => new DemoConnection(2026, () => NOW, 0);

describe('demo plugin: traffic anomalies', () => {
  it('reports the anomaly module', async () => {
    await expect(getAgentStatus(demo())).resolves.toMatchObject({
      info: {
        capabilities: expect.arrayContaining(['anomaly']),
        modules: expect.arrayContaining(['anomaly']),
      },
    });
  });

  it('has one severe traffic spike of the desktop', async () => {
    const conn = demo();
    const e = await agentEvents(conn, {
      start: now - 3 * 86_400,
      end: now,
      types: ['traffic_spike', 'upload_high', 'conns_high'],
    });
    expect(e.events).toEqual([expect.objectContaining({ type: 'traffic_spike', value: 1_288_490_189, severe: true })]);
    const desk = (await getAgentDevices(conn)).find((d) => d.hostname === 'Desk-PC')!;
    expect(e.events[0].mac).toBe(desk.mac);
    const mine = await agentEvents(conn, { start: now - 3 * 86_400, end: now, mac: desk.mac, types: ['traffic_spike'] });
    expect(mine.count).toBe(1);
    // every other event still has no severity
    const all = await agentEvents(conn, { start: now - 86_400, end: now, limit: 1000 });
    expect(all.events.filter((x) => x.severe !== undefined).every((x) => x.type === 'traffic_spike')).toBe(true);
  });
});
```

- [ ] **Step 2: 确认失败**

Run: `npx jest src/api/connection/demo/anomaly.contract.test.ts`
Expected: FAIL：`capabilities` 不含 `anomaly`；`events` 对 `types: ['traffic_spike', …]` 抛 `invalid`（`EVENT_TYPES` 不认识）。

- [ ] **Step 3: 实现**

`demo/agent.ts`：

```ts
export const DEMO_CAPABILITIES = [
  'traffic',
  'wifi',
  'latency',
  'speedtest',
  'limits',
  'quotas',
  'dns',
  'notify',
  'mqtt',
  'wan_addresses',
  'anomaly',
];
```

（F 已经把 `'wan_addresses'` 加在 `'mqtt'` 之后；照这个顺序补上 `'anomaly'`。）

`Ev` 加字段：

```ts
export interface Ev {
  ts: number;
  type: string;
  mac?: string;
  value?: number;
  /** Anomaly events: rated severe by the plugin. */
  severe?: boolean;
}
```

`eventList` 之前加：

```ts
/** The demo's one traffic anomaly: the desktop pulled a large game update yesterday evening. */
const SPIKE_HOST = 'Desk-PC';
const SPIKE_BYTES = 1_288_490_189; // 1.2 GB in 15 minutes: severe
const spikeEvent = (ctx: Ctx, mac: string): Ev => ({
  ts: localMidnight(ctx.now) - DAY + 21 * HOUR + 40 * MINUTE,
  type: 'traffic_spike',
  mac,
  value: SPIKE_BYTES,
  severe: true,
});
```

`eventList` 的 `forEach` 里 `if (!d.online) …` 之后加：

```ts
    if (d.hostname === SPIKE_HOST) out.push(spikeEvent(ctx, d.mac));
```

`EVENT_TYPES` 数组末尾（F 的 `'wan_address'` 之后）加：

```ts
  'traffic_spike',
  'upload_high',
  'conns_high',
```

`'routelink.info'` 的 `modules` 里 `'notify',` 之后加 `'anomaly',`。

- [ ] **Step 4: 确认通过**

Run: `npx jest src/api/connection/demo`
Expected: 全部 PASS（`contract.test.ts` 里笔记本的上下线断言不受新事件影响，因为它按 `MacBook-Air` 过滤）。

- [ ] **Step 5: 提交**

```bash
git add src/api/connection/demo/agent.ts src/api/connection/demo/anomaly.contract.test.ts
git commit -m "feat(demo): anomaly module and a traffic spike on the demo router"
```

---

### Task 8: 异常事件文案和设备流量页分区

**Files:**
- Create: `src/features/agent/anomaly.ts`
- Test: `src/features/agent/anomaly.test.ts`
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/[mac].tsx:11, 27, 93-101, 179-180`
- Modify: `src/i18n/locales/en/traffic.json`、`src/i18n/locales/zh-CN/traffic.json`（`device` 和 `wan` 之间加 `anomaly`）

**Interfaces:**
- Consumes: Task 6 的 `AgentEvent`、`AgentEventType`；`formatBytes`（`@/utils/format`）。
- Produces（`src/features/agent/anomaly.ts`；E 的时间线有自己的 `describeItem`，不依赖它）：
  - `ANOMALY_TYPES = ['traffic_spike', 'upload_high', 'conns_high'] as const`；`type AnomalyType`
  - `isAnomalyType(type: string): type is AnomalyType`
  - `interface AnomalyLine { type: AnomalyType; title: \`traffic:anomaly.kind.${AnomalyType}\`; detail: \`traffic:anomaly.detail.${AnomalyType}\`; vars: { amount: string }; severe: boolean }`
  - `anomalyLine(e: AgentEvent): AnomalyLine | undefined`

设备页的"上下线记录"按相邻事件算持续时间，异常事件不能混进去，所以单独一个分区，只在插件有 `anomaly` 能力且这段时间有异常时出现。

- [ ] **Step 1: 写失败的测试**

`src/features/agent/anomaly.test.ts`：

```ts
import { formatBytes } from '@/utils/format';

import { ANOMALY_TYPES, anomalyLine, isAnomalyType } from './anomaly';

describe('anomaly events', () => {
  it('knows the plugin types', () => {
    expect(ANOMALY_TYPES).toEqual(['traffic_spike', 'upload_high', 'conns_high']);
    expect(isAnomalyType('upload_high')).toBe(true);
    expect(isAnomalyType('wan_up')).toBe(false);
  });

  it('describes spikes and uploads in bytes, connections as a count', () => {
    expect(
      anomalyLine({ ts: 1, type: 'traffic_spike', mac: 'AA:BB:CC:00:11:22', value: 1_288_490_189, severe: true }),
    ).toEqual({
      type: 'traffic_spike',
      title: 'traffic:anomaly.kind.traffic_spike',
      detail: 'traffic:anomaly.detail.traffic_spike',
      vars: { amount: formatBytes(1_288_490_189) },
      severe: true,
    });
    expect(anomalyLine({ ts: 1, type: 'upload_high', value: 367_001_600 })).toMatchObject({
      vars: { amount: formatBytes(367_001_600) },
      severe: false,
    });
    expect(anomalyLine({ ts: 1, type: 'conns_high', value: 180, severe: false })?.vars).toEqual({ amount: '180' });
  });

  it('ignores other events', () => {
    expect(anomalyLine({ ts: 1, type: 'device_online' })).toBeUndefined();
  });
});
```

- [ ] **Step 2: 确认失败**

Run: `npx jest src/features/agent/anomaly.test.ts`
Expected: FAIL，`Cannot find module './anomaly'`。

- [ ] **Step 3: 实现**

`src/features/agent/anomaly.ts`：

```ts
import type { AgentEvent, AgentEventType } from '@/api/services/agent';
import { formatBytes } from '@/utils/format';

/** Event types of the plugin's traffic anomaly detection (plugin 1.2.0, capability `anomaly`). */
export const ANOMALY_TYPES = ['traffic_spike', 'upload_high', 'conns_high'] as const satisfies readonly AgentEventType[];
export type AnomalyType = (typeof ANOMALY_TYPES)[number];

export const isAnomalyType = (type: string): type is AnomalyType => (ANOMALY_TYPES as readonly string[]).includes(type);

/** What a screen shows for an anomaly event: i18n keys plus their values. */
export interface AnomalyLine {
  type: AnomalyType;
  /** "Traffic spike" */
  title: `traffic:anomaly.kind.${AnomalyType}`;
  /** "1.2 GB in 15 minutes, far above its usual" */
  detail: `traffic:anomaly.detail.${AnomalyType}`;
  vars: { amount: string };
  severe: boolean;
}

export function anomalyLine(e: AgentEvent): AnomalyLine | undefined {
  if (!isAnomalyType(e.type)) return undefined;
  const value = e.value ?? 0;
  return {
    type: e.type,
    title: `traffic:anomaly.kind.${e.type}`,
    detail: `traffic:anomaly.detail.${e.type}`,
    vars: { amount: e.type === 'conns_high' ? String(value) : formatBytes(value) },
    severe: e.severe === true,
  };
}
```

`en/traffic.json`：`"device": { … },` 之后加

```json
  "anomaly": {
    "title": "Unusual traffic",
    "severe": "Severe",
    "kind": {
      "traffic_spike": "Traffic spike",
      "upload_high": "Sustained upload",
      "conns_high": "Many connections"
    },
    "detail": {
      "traffic_spike": "{{amount}} in 15 minutes, far above its usual",
      "upload_high": "Sent {{amount}} in an hour",
      "conns_high": "{{amount}} connections open at once"
    }
  },
```

`zh-CN/traffic.json` 同一位置：

```json
  "anomaly": {
    "title": "流量异常",
    "severe": "高危",
    "kind": {
      "traffic_spike": "流量突增",
      "upload_high": "持续高上行",
      "conns_high": "并发连接偏高"
    },
    "detail": {
      "traffic_spike": "15 分钟流量 {{amount}}，远高于平时",
      "upload_high": "1 小时上传 {{amount}}",
      "conns_high": "同时有 {{amount}} 个连接"
    }
  },
```

`traffic/[mac].tsx`：import 区加 `import { ANOMALY_TYPES, anomalyLine } from '@/features/agent/anomaly';`（按字母顺序放在 `@/features/agent/AgentGate` 之后）。`Content` 里 `const events = useAgentEvents(…);` 之后加：

```tsx
  const anomalies = useAgentEvents(
    info.capabilities.includes('anomaly') ? { mac, start, end, types: [...ANOMALY_TYPES], limit: 50 } : null,
  );
  const anomalyRows = (anomalies.data?.events ?? []).flatMap((e) => {
    const line = anomalyLine(e);
    return line ? [{ e, line }] : [];
  });
```

上下线记录的 `</ListSection>` 之后、`</>` 之前加：

```tsx
      {anomalyRows.length && shown ? (
        <ListSection title={t('traffic:anomaly.title')}>
          {anomalyRows.map(({ e, line }) => (
            <ListRow
              key={`${e.ts}-${e.type}`}
              title={line.severe ? `${t(line.title)} · ${t('traffic:anomaly.severe')}` : t(line.title)}
              subtitle={t(line.detail, line.vars)}
              value={fmt(e.ts)}
              left={<StatusDot status={line.severe ? 'offline' : 'warning'} />}
            />
          ))}
        </ListSection>
      ) : null}
```

- [ ] **Step 4: 确认通过**

Run: `npx jest src/features/agent/anomaly.test.ts src/i18n`，再 `npm run typecheck`
Expected: PASS；typecheck 无错（`t(line.title)` 等是联合字面量键）。

- [ ] **Step 5: 演示模式里看一眼**

`npm start`（需要 dev build；没有就跳过并在执行记录里注明），演示模式 → 流量 → `Desk-PC`，时间范围选"最近 7 天"：上下线记录下方有"流量异常"，一行"流量突增 · 高危 / 15 分钟流量 1.2 GB，远高于平时"。

- [ ] **Step 6: 时间线核对（E 已合入时）**

E 的 `src/features/timeline/text.ts` 已经按 `traffic_spike` / `upload_high` / `conns_high` 写描述、按 `severe` 标高危，"流量异常"筛选项在 `info.capabilities` 含 `anomaly` 时出现。这里不改 E 的代码，只确认演示的那次突增进了时间线：

Run: `npx jest src/features/timeline src/api/connection/demo/timeline.contract.test.ts`
Expected: PASS。演示模式 → 更多 → 时间线 → 昨天：`Desk-PC` 一行"流量突增"并带高危标记。E 未合入就跳过。

- [ ] **Step 7: 提交**

```bash
git add src/features/agent/anomaly.ts src/features/agent/anomaly.test.ts "src/app/(tabs)/(overview,devices,wireless,network,more)/network/traffic/[mac].tsx" src/i18n/locales/en/traffic.json src/i18n/locales/zh-CN/traffic.json
git commit -m "feat(app): unusual traffic on a device's traffic page"
```

---

### Task 9: 推送渠道页的"流量异常"订阅项

**Files:**
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/more/agent/notify/[section].tsx:6-16, 57-66, 70, 183-191`
- Create: `src/features/agent/notify-screen.test.tsx`

**Interfaces:**
- Consumes: Task 6 的 `notifyEventsFor`、`NotifyEvent` 和 `control:notify.events.anomaly` 文案；Task 7 的演示能力。
- Produces: 无（界面）。`BLANK.events` 保持四项，新渠道默认不订阅异常。

Task 6 之后渠道页已经列出全部 `NOTIFY_EVENTS`（含 `anomaly`），所以"默认关"的用例一写就绿；红灯来自"旧插件不显示"的用例。

- [ ] **Step 1: 写测试**

`src/features/agent/notify-screen.test.tsx`：

```tsx
/**
 * The push channel screen on the demo router: "unusual traffic" is offered by a plugin 1.2.0 build, off for a
 * new channel while the other events are on, and not offered by an older build.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import ChannelScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/more/agent/notify/[section]';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

/** Capabilities the plugin reports instead of the demo's own (an older build); undefined: the demo's. */
let mockCapabilities: string[] | undefined;

jest.mock('@/hooks/agent-queries', () => {
  const actual = jest.requireActual('@/hooks/agent-queries');
  return {
    ...actual,
    useAgentStatus: () => {
      const status = actual.useAgentStatus();
      if (!mockCapabilities || status.data?.state !== 'ok') return status;
      return { ...status, data: { ...status.data, info: { ...status.data.info, capabilities: mockCapabilities } } };
    },
  };
});
jest.mock('@/ui/Toast', () => ({ useToast: () => jest.fn() }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ section: 'new' }),
}));
jest.mock('@/ui/Screen', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Screen: ({ children }: { children: ReactNode }) => createElement(View, null, children) };
});

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return (
    <QueryClientProvider client={client}>
      <ActiveRouterProvider>{ui}</ActiveRouterProvider>
    </QueryClientProvider>
  );
}

const ANOMALY = 'Unusual traffic (spikes, heavy upload, many connections)';
const OUTAGE = 'Internet outages and recovery';

/** A toggle's state: iOS renders a Switch (value), Android the capsule (accessibilityState.checked). */
const isOn = (label: string) => {
  const el = screen.getByRole('switch', { name: label });
  return (el.props.value ?? el.props.accessibilityState?.checked) as boolean;
};

beforeAll(() => initI18n('en'));
beforeEach(() => {
  mockCapabilities = undefined;
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
});

it('offers unusual traffic, off for a new channel', async () => {
  await render(wrap(<ChannelScreen />));
  expect(await screen.findByText(ANOMALY, {}, { timeout: 20_000 })).toBeTruthy();
  expect(isOn(ANOMALY)).toBe(false);
  expect(isOn(OUTAGE)).toBe(true);
}, 60_000);

it('does not offer it where the plugin cannot detect it', async () => {
  mockCapabilities = ['traffic', 'limits', 'quotas', 'notify'];
  await render(wrap(<ChannelScreen />));
  expect(await screen.findByText(OUTAGE, {}, { timeout: 20_000 })).toBeTruthy();
  expect(screen.queryByText(ANOMALY)).toBeNull();
}, 60_000);
```

- [ ] **Step 2: 确认失败**

Run: `npx jest src/features/agent/notify-screen.test.tsx`
Expected: 第一个用例 PASS；第二个 FAIL：`expect(received).toBeNull()`，找到了 "Unusual traffic (…)"。

- [ ] **Step 3: 实现**

`[section].tsx` 的 import 改成（`NOTIFY_EVENTS` 换成 `notifyEventsFor`，加 `type NotifyEvent`）：

```tsx
import {
  channelChanges,
  channelEdited,
  deleteRule,
  notifyEventsFor,
  NOTIFY_TYPES,
  validateChannel,
  type NotifyChannel,
  type NotifyEvent,
  type NotifyType,
} from '@/api/services/agent-rules';
```

`ChannelScreen` 里 `AgentGate` 的子函数改成接收 `info`：

```tsx
      <AgentGate>
        {(info) =>
          rules.data && (isNew || channel) ? (
            <ChannelForm
              channel={channel ?? { ...BLANK, url: DEFAULT_URL.bark ?? '' }}
              events={notifyEventsFor(info.capabilities)}
            />
          ) : (
            <Skeleton height={240} radius={22} />
          )
        }
      </AgentGate>
```

`function ChannelForm({ channel }: { channel: NotifyChannel }) {` 改成：

```tsx
function ChannelForm({ channel, events }: { channel: NotifyChannel; events: NotifyEvent[] }) {
```

事件分区里 `{NOTIFY_EVENTS.map((e) => (` 改成 `{events.map((e) => (`。（已订阅异常的渠道在旧插件上不显示这一项，但保存时 `c.events` 里的 `anomaly` 原样写回，不会被悄悄删掉。）

- [ ] **Step 4: 确认通过**

Run: `npx jest src/features/agent/notify-screen.test.tsx src/api/services/agent-rules.test.ts`，再 `npm run typecheck && npm run lint`
Expected: 全部 PASS，lint 0 警告。

- [ ] **Step 5: 提交**

```bash
git add "src/app/(tabs)/(overview,devices,wireless,network,more)/more/agent/notify/[section].tsx" src/features/agent/notify-screen.test.tsx
git commit -m "feat(app): offer the unusual-traffic subscription where the plugin supports it"
```

---

### Task 10: 插件 1.2.0 和总检

**Files:**
- Modify: `openwrt/routelinkd/Makefile:4, 21-28`
- Modify: `openwrt/luci-app-routelink/Makefile:4`
- Modify: `openwrt/RELEASE_NOTES.md:4`
- Modify: `docs/superpowers/specs/2026-10-05-routelink-agent-design.md`（§4、§5.4 之后、§7、§11）

**Interfaces:**
- Consumes: 全部前序任务。
- Produces: 插件版本 1.2.0（`info.version`、包名）。

- [ ] **Step 1: 版本号**

两个 Makefile 的 `PKG_VERSION:=1.1.1` 改成 `PKG_VERSION:=1.2.0`（`PKG_RELEASE` 保持 1）。`openwrt/routelinkd/Makefile` 的 `Package/routelinkd/description` 里

```
  and where devices go, and sends push messages. Serves everything over
```

改成

```
  and where devices go, flags unusual traffic, and sends push messages.
  Serves everything over
```

（保持每行两个空格缩进。）

- [ ] **Step 2: 发布说明**

`openwrt/RELEASE_NOTES.md` 第 3 行空行之后、`**New in 1.1.1:**` 之前加。第一条是 F 交给 G 的条目（F 计划 Task 13 Step 3，执行记录里也有一份；两处不一致时以 F 执行记录为准）：

```markdown
**New in 1.2.0:**
- WAN address history: the plugin records every change of the public IPv4 address and the delegated IPv6 prefix (kept for 365 days); the app shows it under the WAN interface and in the timeline.
- Unusual traffic: the plugin flags a device that uses far more than usual in 15 minutes (at least 80 MB and 3.5 times its usual), sends 30 MB or more in an hour (at least 45 % of its traffic) or keeps 150 or more connections open. Push channels can subscribe to it (off by default); `option anomaly '0'` in `/etc/config/routelink` (or LuCI → Settings) switches detection off.

```

- [ ] **Step 3: 插件设计同步**

`docs/superpowers/specs/2026-10-05-routelink-agent-design.md`（按内容定位，F 已在附近加过行）：

1. §4 `capabilities` 那一句（F 已在末尾补了 `wan_addresses`）再接：`` 1.2.0 起另有 `anomaly`（流量异常检测，见 `docs/superpowers/plans/2026-12-30-homelab-g-anomaly.md`）``。
2. §5.4 末尾（`## 6.` 之前）加一节：

```markdown
### 5.5 流量异常（主路由，1.2.0）

- **输入**：每分钟关闭的互联网类分钟记录（收、发字节，连接数峰值），只看真实设备；路由器本机、无法识别的地址和 WAN 计数不看。
- **状态**（`core/anomaly`，每台设备约 504 字节）：最近 60 分钟逐分钟收发的环形缓冲；15 分钟段总量的滑动平均（权重 96 段，约 24 小时）和已观察的段数；每种异常上次告警的时间。
- **规则**：最近 15 分钟 ≥ 80 MB、已观察 ≥ 4 段且 ≥ 平均值 × 3.5（平均值至少按 4 MB 算）记 `traffic_spike`，≥ 6 倍或 ≥ 500 MB 为高危；最近 60 分钟上行 ≥ 30 MB 且占 ≥ 45% 记 `upload_high`，≥ 200 MB 为高危；连接数 ≥ 150 记 `conns_high`。同一设备同一种 1 小时内只记一次。
- **重启**：第一次用到时从存储读最近 6 小时的分钟记录预热，从事件表读最近 1 小时的异常恢复冷却。时钟跳变、清空流量后重新开始。
- **开关**：`main.anomaly`（默认开）。
```

3. §7 方法表 `events` 一行的说明末尾加：`；流量突增、持续高上行、并发连接偏高，带 `value` 和布尔 `severe`（1.2.0）`。
4. §7 UCI 示例 `option wifi '1'` 之后加一行：`	option anomaly '1'              # 流量异常检测（主路由，1.2.0）`；`list events 'device_new'` 那行的注释改成 `# device_new | device_watch | quota | outage | anomaly`。
5. §11 事件表末尾加一行：`| 流量异常（\`anomaly\`，1.2.0） | 流量突增、持续高上行、并发连接偏高（§5.5），带倍数或占比；新建渠道时默认不选 |`，表上方"新建渠道时默认四项全选"改成"新建渠道时默认选前四项"。

- [ ] **Step 4: 总检**

```bash
grep -rn "1\.1\.1" openwrt/routelinkd/Makefile openwrt/luci-app-routelink/Makefile
scripts/agent-test.sh
scripts/verify.sh
```

Expected: `grep` 无输出；C 单测全过；`verify.sh` 的 typecheck、eslint（0 警告）、jest 全过。插件集成测试（Task 4 Step 6）在打包后的 1.2.0 上再跑一次，`info.version` 为 `1.2.0`：

```bash
export RL_AGENT_NAME=rl-g RL_AGENT_NET=60 RL_AGENT_PORT=18680
scripts/agent-router.sh up && scripts/agent-build.sh && scripts/agent-dev-install.sh && scripts/traffic-lab.sh up
MSYS_NO_PATHCONV=1 docker exec rl-g-owrt ubus call routelink info | grep '"version"'
ROUTER_URL=http://127.0.0.1:18680 ROUTER_CONTAINER=rl-g-owrt LAB_CLIENT=rl-g-lab-client LAB_SERVER=rl-g-lab-server LAB_SERVER_IP=172.61.0.10 \
  npx jest -c jest.agent.config.js
scripts/traffic-lab.sh down && scripts/agent-router.sh down
rm -rf E:/tmp/routelink-g-anomaly
```

Expected: `"version": "1.2.0"`；全部 agent 测试 PASS。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/Makefile openwrt/luci-app-routelink/Makefile openwrt/RELEASE_NOTES.md docs/superpowers/specs/2026-10-05-routelink-agent-design.md
git commit -m "chore(agent): plugin version 1.2.0"
```

打标签发布不在这个计划里，要先征得用户同意。

---

## 和方案不同或方案没写的决定

1. **连接数来源**：方案写"`rl_agg_conns` 的当前连接数"。`rl_agg_conns` 每次采样把连接数记成分钟桶的峰值，分钟记录关闭时就带着 `conns`；直接用这个峰值，不另开输入。
2. **AP 角色**：理解为"只是 AP 的路由器"。这种路由器本来就不记流量（`rl_daemon_traffic_on` 要求网关角色），`anomaly_on` 再显式要求 `role.gateway`；网关兼 AP 的路由器上，连无线的设备照常检测。
3. **重启**：方案没写。启动后第一个分钟关闭时，从存储读最近 6 小时（`RL_AN_PRIME_SEC`）的分钟记录预热，并从事件日志读最近 1 小时的异常恢复冷却；没取 24 小时，是为了在 256 台设备的闪存路由器上一次只读约 3 MB。
4. **时钟跳变、清空流量、改数据目录、关掉检测**：检测器状态清空，下一分钟重新预热。
5. **`conns_high` 的高危**：方案没定义，一律不高危。
6. **Home Assistant**：方案没提，但 `rl_daemon_notify` 同时交给 HA；不加的话 HA 收到 `event_type: unknown`，所以 HA 事件实体加了 `anomaly`。
7. **ACL**：方案说 F、G 都改 ACL；G 没有新方法，`info`、`events`、UCI `routelink` 都已有权限，不改。
8. **事件种数**：编号 1–19 共 19 种（方案写"20 种"是把 `RL_EV_TYPE_END` 也算上了），都在 32 位掩码内。
9. **"设备详情显示"**：放在插件的设备流量页（`network/traffic/[mac].tsx`），单独分区；"上下线记录"按相邻事件算时长，不能混入。设备详情页里这台设备的时间线由计划 E 负责，E 已自带这三种类型的描述。
10. **App 的 `AgentEvent.severe` / `parseEvents`**：E 先合入时由 E 加，G 只加 `AgentEventType` 的三个成员；E 未合入时 G 补上（Task 6 标明的步骤）。
11. **误报风险**（照方案实现，记在这里供以后调阈值）：每天晚上固定看几小时 4K 的电视，平均值约是白天和夜里摊薄后的值，晚上 15 分钟的量常常超过 3.5 倍，会每小时报一次。推送默认不订阅，所以只进事件和时间线。

## 执行记录（实施过程中填写）

| 项目 | 结论 |
|---|---|
| 失败信号（Task 4 Step 2） | 旧插件（1.1.1）：三个用例都打印 `skipped: this plugin build has no anomaly detection`，`grep -c` 为 0；新插件：事件 2 条，3/3 通过。 |
| pkill 模式 | `pkill -f` 的模式写成 `'[/]tmp/rl-hold.py'`，否则会匹配到 `sh -c` 自己的命令行而把自己杀掉。 |
| `control.agent.ts` 的配额封禁用例 | 在 1.1.1（G 之前）和 1.2.0 上同样失败（curl `-m 60`，两台新路由器各一次），属于已有问题，与 G 无关；Docker 里路由器会报 nft flowtable 错误。 |
| 与计划不同 | (1) `info.modules` 只在检测真的在跑时列出 `anomaly`：守护进程新增 `rl_daemon_anomaly_on()`（模块开、网关角色、时钟已校准），`info.modules` 和采样共用它（M1）；(2) 演示里 `Desk-PC` 昨晚 21:40–21:55 加了一段与突增事件吻合的下载（约 1.2 GB），图表与事件一致，契约测试断言该时段至少约 1 GB（M3）；(3) 集成测试：上传量超过 150 MiB 时跳过并警告，conns/上传两个用例各加 480 秒超时，上传分支在冷却期内重跑时也打印警告（I1、I2）；(4) 新增设备流量页的屏幕测试，覆盖旧插件不带新类型名、新插件显示演示突增（M4）；(5) 几处排序和文字的小修（M8）。 |
| 遗留 | M2 事件时间是检测时刻而不是那一分钟的结束；M5 旧版 App 保存通道时会丢掉未知的订阅（`anomaly`）；M6 首次分钟结束时回放 6 小时记录会让事件循环停顿一次；M7 Home Assistant 的事件没有 `ratio` / `share`；阈值边界（3.5 倍、4 段、45 %、6 倍、500/200 MiB、4 MiB 下限）没有单测；有 4 MiB 下限时，突增几乎总是"高危"（计划的第 2 个问题）；新设备约 46 分钟后就会被判断（计划的第 3 个问题）；演示外观没看（没有模拟器）。 |

