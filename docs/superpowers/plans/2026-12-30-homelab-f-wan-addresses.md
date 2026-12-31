# 借鉴 homelab-os：F. WAN 地址变化记录 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> 设计文档：`docs/superpowers/specs/2026-12-30-homelab-borrowings-design.md`（下文简称"设计"）§0 总体、§F、§测试。
> 插件的总设计：`docs/superpowers/specs/2026-10-05-routelink-agent-design.md`（下文简称"插件设计"）。
> 写法参照 `docs/superpowers/plans/2026-10-06-routelink-p4.md`。

**Goal:** routelinkd 在路由器上持续记录 WAN 的公网 IPv4 和委派 IPv6 前缀的每次变化（保留 365 天），经 ubus `wan_addresses` 交给 App；App 在 WAN 接口页显示"地址历史"，时间线里的地址变化事件显示具体地址，交给 AI 的日志里的 IPv6 地址按隐私设置处理。

**Architecture:** 纯逻辑（挑地址、判断变化、记录编解码、查询）放 `core/wanaddr.c`，在宿主机上用 CMake 单测（ASan/UBSan）；`sys/netinfo.c` 在已有的 `network.interface dump` 里顺带取出 WAN 地址，`sys/daemon.c` 每次刷新网络视图后交给 `core/wanaddr`，定稿的记录追加到 `core/series` 文件 `wan_addr`，同时写一条 `wan_address` 事件。App 侧按现有分层：`services/agent-diag.ts`（解析和调用）→ `hooks/agent-queries.ts` → 页面；演示连接实现同一方法。

**Tech Stack:** C11 + libubox/libubus（routelinkd），CMake/ctest（Docker 里跑），TypeScript、React Native、Expo Router、React Query、jest-expo、i18next。

## Global Constraints

- 插件版本：设计 §0 "插件版本 1.2.0 在两者（F、G）都合入后发布"。本计划**不改** `openwrt/routelinkd/Makefile` 的 `PKG_VERSION`（仍是 1.1.1），也不改 `openwrt/RELEASE_NOTES.md`；版本号和发布说明由后合入的 G 一起改，F 的发布说明条目见 Task 13 第 3 步，交给 G。
- 不改 `AGENT_API`（`src/api/services/agent.ts`，`RL_API_VERSION`）：新增方法、新增事件类型都向后兼容，旧 App 把未知事件类型当 `unknown` 忽略。
- 事件编号（和 G 的约定）：`RL_EV_WAN_ADDRESS` 紧接在 `RL_EV_LIMIT_APPLIED` 之后、`RL_EV_TYPE_END` 之前（数值 16），名字 `wan_address`，`a` = 原因（1 = 重拨后，2 = 运行中更换）。G 的三种类型追加在它后面。
- ubus：`wan_addresses {start, end}` → `{ records: [{ ts, reason, ipv4?, prefix? }] }`，`prefix` 写成 `"2001:db8:1::/56"` 的形式；加入 ACL 的 read 列表；`info.capabilities` 加 `wan_addresses`。
- 存储：`core/series` 的 32 字节记录，文件 `wan_addr`，保留 365 天，按 `rl_series_compact` 清理（设计 §F 的字节表）。
- 分层：界面 → hooks → `src/api/services` → 协议 → `RouterConnection`；界面不直接调 ubus。每个新的服务调用都要有演示实现（`src/api/connection/demo/`）并进契约测试。
- 字符串：所有新字符串同时进 `src/i18n/locales/en/` 和 `src/i18n/locales/zh-CN/`，键、`{{变量}}` 一致，不留空串（`i18n.test.ts`）。代码和代码注释用英文，计划和设计用中文。
- 仓库里不放真实地址：只用文档地址段 `203.0.113.0/24`、`198.51.100.0/24`、`2001:db8::/32`，以及实验环境的 Docker 地址 `172.<n>.0.x`。
- 大文件和缓存放 E 盘：运行 jest、构建之前 `export TMP=E:/tmp/routelink-f TEMP=E:/tmp/routelink-f`（jest 的默认缓存目录跟随它）；做完删掉 `E:/tmp/routelink-f`。
- 每次提交前跑 `scripts/verify.sh`（typecheck + eslint `--max-warnings 0` + jest）；C 单测用 `scripts/agent-test.sh [ctest -R 过滤]`（Docker，ASan/UBSan）。
- 测试路由器是各工作区共用的：插件集成测试用自己的实例（`RL_AGENT_NAME` / `RL_AGENT_NET` / `RL_AGENT_PORT`，见 Task 7），不要 `up` 默认的 `routelink-agent-owrt`。

---

## 0. 和设计不同的决定、设计没写清的地方

1. **什么时候读地址**：设计写"在处理 netifd `ifup` / `update` 的地方读 `network.interface.<wan> status`"。改为：每次刷新网络视图（`names_timer_cb` 里的 `rl_netinfo_refresh`，收到任何 `network.interface` 事件后 1 秒、平时每 60 秒）之后比较一次，地址直接从那次 `network.interface dump` 里取（`ipv4-address`、`ipv6-prefix`），不另外调用 `status`。原因：DHCPv6 续租换前缀时不一定有 `ifup`；各版本 netifd 是否在 ubus 上发 `ifupdate` 不确定。`on_netifd_event` 另外接受 `ifupdate`（有就立即刷新，没有也不影响）。
2. **定稿等待 60 秒**（`RL_WANADDR_SETTLE`）：重拨时 IPv4 先到、IPv6 前缀几秒后才到，如果一看到变化就写，一次重拨会变成两条记录，第二条还会被误标成"运行中更换"。所以看到变化后先挂起 60 秒，期间的后续变化合进同一条，到时用最后的地址写入；记录的 `ts` 是第一次看到变化的时间。期间地址又变回已记录的那组，就当没发生。WAN 断开（`ifdown`）、守护进程退出、换数据目录时，挂起的变化立即写入。
3. **原因的判断**：变化在 WAN 的 `ifup` 之后 60 秒内第一次看到的算"重拨后"（1），否则算"运行中更换"（2）。守护进程启动后第一次看到地址时也按"刚连上"算（重启路由器、重启插件期间的变化多半是重拨）。
4. **第一条记录**：文件里还没有记录时（新装插件、数据被清空后的第一次），记一条原因 3 = "开始记录"（`initial`），不写事件（不是变化，时间线不显示）。设计的原因只有 1、2，这是补充。
5. **IPv4 暂时缺失也不算变化**：设计只说前缀暂时缺失不算变化。同样处理 IPv4（只有 IPv6 先回来时），缺的那部分沿用上一条记录。
6. **挑哪个前缀**：只接受全球单播（`2000::/3`），排除 ULA、链路本地；设计说"取前缀最长、最先出现的那个"，照字面实现为"前缀长度最大的，长度相同取先出现的"。实际上运营商一般只委派一个前缀，两种理解结果相同。WAN 接口指防火墙里带 `masq` 的区域里的接口，加上 netifd 为它们生成的动态接口（PPPoE 的 `wan_6`），IPv4 优先取带 IPv4 默认路由的那个接口。
7. **ubus 的 `reason` 用字符串**：`"redial"` | `"changed"` | `"initial"`（和 `outages` 的 `cause` 一致）；事件的 `value` 仍是数字 1、2。`records` 新的在前，最多 1000 条，范围最长 10 年（和 `latency` 一致）。
8. **事件时间**：`wan_address` 事件在记录定稿时写，时间是写入时刻（比记录的 `ts` 晚不到约 61 秒），事件表保持按时间追加。App 找事件对应的记录：`ts` 不晚于事件、最多早 10 分钟的最新一条。
9. **只在网关角色、时钟可信时记录**（`d->role.gateway && d->synced`）：对时之前的时间不可信，和其他数据一样。
10. **清空数据**：新增 `RL_RESET_WAN = 64`，只包含在 `reset {scope: "all"}` 里；`latency` 的范围不变（LuCI 设置页"清空延迟和断网记录"的文字不用改）。清空后不补记当前地址，等下一次真正的变化。
11. **占用上限**：`wan_addr` 最多占数据目录上限的 1/64（一年几百条，不到 20 KB，上限只防异常抖动）。
12. **LuCI 不加页面**：设计没要求；LuCI 的事件列表只按设备事件过滤，不受新类型影响。
13. **AI 脱敏**：设计写"交给 AI 的工具结果里去掉这些公网地址"。现在没有任何 AI 工具读 `wan_addresses` 或事件表，地址历史流向 AI 的唯一途径是系统日志（`read_log`：pppd、odhcp6c 的日志行里有 WAN 的 IPv4 和前缀），而 `scrubText` 目前只处理 IPv4，IPv6 地址原样发出。所以这一项实现为：`scrubText` 按同一套隐私设置处理 IPv6 地址和前缀（默认只留前 3 组，关闭"IP 地址"时换成 `[ip]`），顺带修正 `maskIp` 在前 3 组里有 `::` 时的输出（原来 `2001:db8::1` 会变成 `2001:db8:::*`）。
14. **演示**：近 30 天 4 次变化（3 次重拨、1 次只换前缀），另有数据开始时的一条"开始记录"；最新一条就是演示 WAN 现在的地址 `203.0.113.45`。

## 1. 接口约定

### 1.1 记录（文件 `wan_addr`，`core/series`，kind `0x5701`）

| 字节 | 内容 |
| --- | --- |
| 0–3 | ts（u32 LE），第一次看到这次变化的时间 |
| 4 | 原因：1 = 重拨后，2 = 运行中更换，3 = 开始记录 |
| 5 | IPv6 前缀长度（0 = 无） |
| 6–7 | 保留（0） |
| 8–11 | IPv4，网络字节序（全 0 = 无） |
| 12–27 | IPv6 前缀，主机位为 0 |
| 28–31 | 保留（0） |

### 1.2 ubus

- `wan_addresses`（`start`、`end`，都必填，`start < end`，最长 10 年）→ `{ "records": [ { "ts": 1767000000, "reason": "redial", "ipv4": "203.0.113.45", "prefix": "2001:db8:45::/56" } ] }`。没有的部分不出现。新的在前，最多 1000 条。参数不对：`INVALID_ARGUMENT`；读文件出错：`UNKNOWN_ERROR`。
- `events` 里的新类型：`{ "ts": …, "type": "wan_address", "value": 1 }`（1 重拨后、2 运行中更换）。
- `info.capabilities` 增加 `"wan_addresses"`。

### 1.3 C（`core/wanaddr.h`）

见 Task 1–3 的 **Interfaces**。`sys/` 侧：`rl_netinfo.wan_addr`（`rl_wanaddr_snap`），`rl_daemon` 的 `wan_addrs`（`rl_series *`）、`wan_track`（`rl_wanaddr`）、`wan_addr_timer`，`RL_RESET_WAN`。

### 1.4 TypeScript

- `src/api/services/agent-diag.ts`：`WanAddressReason`、`WanAddressRecord`、`parseWanAddresses`、`agentWanAddresses`、`hasWanAddresses`。
- `src/api/services/agent.ts`：`AgentEventType` 加 `'wan_address'`。
- `src/hooks/agent-queries.ts`：`WAN_HISTORY_DAYS`、`useWanAddresses`。
- `src/features/network/wan-history.ts`：`wanAddressText`、`isWanInterface`（Task 11），`recordForEvent`、`wanAddressEventText`（Task 12，找不到记录时返回 `undefined`，E 用自己的文字）。
- E 的 `describeItem`、`describeRow` 多一个可选参数 `wanAddresses`，`TimelineSection` 多一个可选 prop `wanAddresses`（Task 12）。
- `src/ai/redact.ts`：`isIpv6`，`scrubText` 和 `maskIp` 的行为变化。

## 2. 文件

| 文件 | 改动 | 职责 |
| --- | --- | --- |
| `openwrt/routelinkd/src/core/wanaddr.h`、`.c` | 新建 | 纯逻辑：挑地址、判断变化、编解码、恢复、查询 |
| `openwrt/routelinkd/src/tests/test_wanaddr.c` | 新建 | 上面的单测（CMake 自动收进 `tests/test_*.c`） |
| `openwrt/routelinkd/src/core/events.h`、`.c`、`tests/test_events.c` | 改 | 新事件类型 |
| `openwrt/routelinkd/src/sys/netinfo.h`、`.c` | 改 | dump 里取 WAN 地址 |
| `openwrt/routelinkd/src/sys/daemon.h`、`.c` | 改 | 打开、比较、写入、提交、清理、清空 |
| `openwrt/routelinkd/src/sys/api.c` | 改 | `wan_addresses` 方法、能力、`reset all` |
| `openwrt/routelinkd/files/routelink.acl.json` | 改 | read 列表 |
| `test/agent/wan-addresses.agent.ts` | 新建 | 插件测试路由器上的集成测试 |
| `src/api/services/agent-diag.ts`、`.test.ts`，`agent.ts` | 改 | App 插件客户端 |
| `src/api/connection/demo/diag.ts`、`agent.ts`、`diag.contract.test.ts` | 改 | 演示和契约 |
| `src/ai/redact.ts`、`redact.test.ts` | 改 | IPv6 脱敏 |
| `src/hooks/agent-queries.ts` | 改 | 查询 hook |
| `src/features/network/wan-history.ts`、`.test.ts`、`wan-history-screen.test.tsx` | 新建 | 展示用的纯函数、页面测试 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/network/wan-history.tsx` | 新建 | 地址历史页 |
| `src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx` | 改 | WAN 接口页的入口 |
| `src/features/navigation/catalog.ts` | 改 | 更多页搜索能找到这一页 |
| `src/i18n/locales/{en,zh-CN}/network.json` | 改 | 字符串 |
| E 的 `src/features/timeline/text.ts`、`text.test.ts`、`TimelineSection.tsx`、`RecentActivityCard.tsx`，`more/timeline.tsx` | 改 | Task 12：地址变化行带上地址 |
| `docs/superpowers/specs/2026-10-05-routelink-agent-design.md` | 改 | 插件设计同步 |

---

## 3. 任务

### Task 1: core/wanaddr —— 记录格式和地址挑选

**Files:**
- Create: `openwrt/routelinkd/src/core/wanaddr.h`
- Create: `openwrt/routelinkd/src/core/wanaddr.c`
- Test: `openwrt/routelinkd/src/tests/test_wanaddr.c`

**Interfaces:**
- Consumes: `core/addr.h`（`rl_ip`、`rl_ip_parse`、`rl_ip_format`、`rl_ip_from_v6`、`RL_IP_STRLEN`），`core/series.h`（`RL_SERIES_REC_SIZE`、`rl_le_put32`、`rl_series_ts`）。
- Produces（后面的任务都用这些名字）：
  - `#define RL_WANADDR_KIND 0x5701`、`RL_WANADDR_KEEP_DAYS 365`、`RL_WANADDR_SETTLE 60`、`RL_WANADDRQ_MAX_ITEMS 1000`、`RL_WANADDRQ_MAX_RANGE (10LL * 366 * 86400)`、`RL_WANADDR_PREFIX_STRLEN (RL_IP_STRLEN + 12)`
  - `typedef enum { RL_WANADDR_REDIAL = 1, RL_WANADDR_CHANGED = 2, RL_WANADDR_INITIAL = 3 } rl_wanaddr_reason;`
  - `typedef struct { uint8_t v4[4]; uint8_t plen; uint8_t prefix[16]; } rl_wanaddr_snap;`
  - `void rl_wanaddr_set_v4(rl_wanaddr_snap *s, const rl_ip *ip, bool replace);`
  - `void rl_wanaddr_offer_prefix(rl_wanaddr_snap *s, const rl_ip *net, uint8_t len);`
  - `bool rl_wanaddr_snap_empty(const rl_wanaddr_snap *s);`
  - `bool rl_wanaddr_snap_eq(const rl_wanaddr_snap *a, const rl_wanaddr_snap *b);`
  - `void rl_wanaddr_encode(uint8_t rec[RL_SERIES_REC_SIZE], int64_t ts, rl_wanaddr_reason reason, const rl_wanaddr_snap *s);`
  - `bool rl_wanaddr_decode(const uint8_t rec[RL_SERIES_REC_SIZE], int64_t *ts, rl_wanaddr_reason *reason, rl_wanaddr_snap *s);`
  - `const char *rl_wanaddr_reason_name(rl_wanaddr_reason r);`
  - `void rl_wanaddr_format(const rl_wanaddr_snap *s, char v4[RL_IP_STRLEN], char prefix[RL_WANADDR_PREFIX_STRLEN]);`

- [ ] **Step 1: 写失败的测试**

新建 `openwrt/routelinkd/src/tests/test_wanaddr.c`：

```c
#include <stdlib.h>
#include <unistd.h>

#include "t.h"

#include "core/wanaddr.h"

#define T0 1700000000

/* A snapshot from strings (NULL: that part missing). */
static rl_wanaddr_snap snap(const char *v4, const char *prefix, int len)
{
	rl_wanaddr_snap s;
	rl_ip ip;
	memset(&s, 0, sizeof(s));
	if (v4 && rl_ip_parse(v4, &ip))
		rl_wanaddr_set_v4(&s, &ip, false);
	if (prefix && rl_ip_parse(prefix, &ip))
		rl_wanaddr_offer_prefix(&s, &ip, (uint8_t)len);
	return s;
}

/* "ts reason ipv4 prefix" of a record, "-" for a missing part, "bad" when it does not decode. */
static void fmt(const uint8_t rec[RL_SERIES_REC_SIZE], char *out, size_t size)
{
	int64_t ts;
	rl_wanaddr_reason reason;
	rl_wanaddr_snap s;
	char v4[RL_IP_STRLEN], prefix[RL_WANADDR_PREFIX_STRLEN];
	if (!rl_wanaddr_decode(rec, &ts, &reason, &s)) {
		snprintf(out, size, "bad");
		return;
	}
	rl_wanaddr_format(&s, v4, prefix);
	snprintf(out, size, "%lld %s %s %s", (long long)ts, rl_wanaddr_reason_name(reason), v4[0] ? v4 : "-",
		 prefix[0] ? prefix : "-");
}

static void record_format(void)
{
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	rl_wanaddr_snap s = snap("203.0.113.45", "2001:db8:1::", 56);
	rl_wanaddr_encode(rec, T0, RL_WANADDR_REDIAL, &s);
	T_EQ_U64(rl_le_get32(rec), T0);
	T_EQ_U64(rec[4], 1);
	T_EQ_U64(rec[5], 56);
	T_EQ_U64(rec[6] | rec[7], 0);
	T_EQ_U64(rec[8], 203); /* network order */
	T_EQ_U64(rec[11], 45);
	T_EQ_U64(rec[12], 0x20);
	T_EQ_U64(rec[13], 0x01);
	T_EQ_U64(rec[28] | rec[29] | rec[30] | rec[31], 0);
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700000000 redial 203.0.113.45 2001:db8:1::/56");

	rl_wanaddr_snap none = snap(NULL, NULL, 0);
	rl_wanaddr_encode(rec, 5, RL_WANADDR_CHANGED, &none);
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "5 changed - -");
	/* a damaged record: unknown reason, impossible prefix length */
	rec[4] = 9;
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "bad");
	rec[4] = RL_WANADDR_CHANGED;
	rec[5] = 129;
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "bad");
	T_EQ_STR(rl_wanaddr_reason_name(RL_WANADDR_INITIAL), "initial");
}

static void picking(void)
{
	rl_wanaddr_snap s;
	rl_ip ip;
	char v4[RL_IP_STRLEN], prefix[RL_WANADDR_PREFIX_STRLEN];
	memset(&s, 0, sizeof(s));
	T_ASSERT(rl_wanaddr_snap_empty(&s));
	/* not public: unique local, link-local, an IPv4 network */
	rl_ip_parse("fd00:1::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 48);
	rl_ip_parse("fe80::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 64);
	rl_ip_parse("203.0.113.0", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 24);
	T_EQ_U64(s.plen, 0);
	/* the first of equal length stays, a longer one replaces it, host bits are cleared */
	rl_ip_parse("2001:db8:1::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 56);
	rl_ip_parse("2001:db8:2::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 56);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(prefix, "2001:db8:1::/56");
	rl_ip_parse("2001:db8:5:ff12::1", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 60);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(prefix, "2001:db8:5:ff10::/60");
	rl_ip_parse("2001:db8:6::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 129);
	T_EQ_U64(s.plen, 60);
	T_EQ_STR(v4, "");
	/* IPv4: the first one unless replaced; IPv6 and 0.0.0.0 are ignored */
	rl_ip_parse("203.0.113.45", &ip);
	rl_wanaddr_set_v4(&s, &ip, false);
	rl_ip_parse("198.51.100.7", &ip);
	rl_wanaddr_set_v4(&s, &ip, false);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(v4, "203.0.113.45");
	rl_wanaddr_set_v4(&s, &ip, true);
	rl_ip_parse("0.0.0.0", &ip);
	rl_wanaddr_set_v4(&s, &ip, true);
	rl_ip_parse("2001:db8::1", &ip);
	rl_wanaddr_set_v4(&s, &ip, true);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(v4, "198.51.100.7");
	T_ASSERT(!rl_wanaddr_snap_empty(&s));
	T_ASSERT(rl_wanaddr_snap_eq(&s, &s));
	rl_wanaddr_snap other = s;
	other.prefix[7] ^= 0x10;
	T_ASSERT(!rl_wanaddr_snap_eq(&s, &other));
}

int main(void)
{
	T_RUN(record_format);
	T_RUN(picking);
	T_DONE();
}
```

- [ ] **Step 2: 运行，确认失败**

Run: `scripts/agent-test.sh test_wanaddr`
Expected: 构建失败，`core/wanaddr.h: No such file or directory`。

- [ ] **Step 3: 写头文件和实现**

新建 `openwrt/routelinkd/src/core/wanaddr.h`（Task 2、3 往里加声明，这里先写全部类型和本任务的函数）：

```c
/*
 * WAN address history (docs/superpowers/plans/2026-12-30-homelab-f-wan-addresses.md): the router's public
 * IPv4 address and delegated IPv6 prefix, one 32-byte core/series record (file wan_addr) per change. Pure
 * logic: picking the addresses out of netifd's interfaces, deciding when a change is recorded and why, the
 * record format, restart recovery and the `wan_addresses` query.
 *
 * Record: ts u32 LE | reason u8 | prefix length u8 (0 = none) | 2 reserved | IPv4 in network order
 * (0.0.0.0 = none) | IPv6 prefix, host bits zero | 4 reserved.
 */
#ifndef RL_WANADDR_H
#define RL_WANADDR_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "core/addr.h"
#include "core/series.h"

#define RL_WANADDR_KIND 0x5701
#define RL_WANADDR_KEEP_DAYS 365
/* A change waits this long for the rest of it: after a redial the prefix often comes seconds after the IPv4. */
#define RL_WANADDR_SETTLE 60
#define RL_WANADDRQ_MAX_ITEMS 1000
#define RL_WANADDRQ_MAX_RANGE (10LL * 366 * 86400)
#define RL_WANADDR_PREFIX_STRLEN (RL_IP_STRLEN + 12)

typedef enum {
	RL_WANADDR_REDIAL = 1,  /* first seen within RL_WANADDR_SETTLE of the WAN coming up */
	RL_WANADDR_CHANGED = 2, /* while the WAN stayed up */
	RL_WANADDR_INITIAL = 3, /* the first record of an empty history: not a change */
} rl_wanaddr_reason;

typedef struct {
	uint8_t v4[4];      /* network order, 0.0.0.0 = none */
	uint8_t plen;       /* 0 = no prefix */
	uint8_t prefix[16]; /* host bits zero */
} rl_wanaddr_snap;

/* ---- picking the addresses ---- */

/* Takes an IPv4 address unless one is set and replace is false; other families and 0.0.0.0 are ignored. */
void rl_wanaddr_set_v4(rl_wanaddr_snap *s, const rl_ip *ip, bool replace);
/* Offers a delegated prefix: global unicast (2000::/3) only; the longest wins, the first among equals. */
void rl_wanaddr_offer_prefix(rl_wanaddr_snap *s, const rl_ip *net, uint8_t len);
bool rl_wanaddr_snap_empty(const rl_wanaddr_snap *s);
bool rl_wanaddr_snap_eq(const rl_wanaddr_snap *a, const rl_wanaddr_snap *b);

/* ---- records ---- */

void rl_wanaddr_encode(uint8_t rec[RL_SERIES_REC_SIZE], int64_t ts, rl_wanaddr_reason reason, const rl_wanaddr_snap *s);
/* False for an unknown reason or a prefix longer than 128 (a damaged record). */
bool rl_wanaddr_decode(const uint8_t rec[RL_SERIES_REC_SIZE], int64_t *ts, rl_wanaddr_reason *reason, rl_wanaddr_snap *s);
/* "redial", "changed" or "initial". */
const char *rl_wanaddr_reason_name(rl_wanaddr_reason r);
/* "203.0.113.45" and "2001:db8:1::/56"; "" for a missing part. */
void rl_wanaddr_format(const rl_wanaddr_snap *s, char v4[RL_IP_STRLEN], char prefix[RL_WANADDR_PREFIX_STRLEN]);

#endif
```

新建 `openwrt/routelinkd/src/core/wanaddr.c`：

```c
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "core/util.h"
#include "core/wanaddr.h"

#define REC RL_SERIES_REC_SIZE

static const uint8_t NO_V4[4];

static bool has_v4(const rl_wanaddr_snap *s)
{
	return memcmp(s->v4, NO_V4, sizeof(NO_V4)) != 0;
}

void rl_wanaddr_set_v4(rl_wanaddr_snap *s, const rl_ip *ip, bool replace)
{
	if (ip->family != 4 || !memcmp(ip->a, NO_V4, sizeof(NO_V4)) || (has_v4(s) && !replace))
		return;
	memcpy(s->v4, ip->a, 4);
}

void rl_wanaddr_offer_prefix(rl_wanaddr_snap *s, const rl_ip *net, uint8_t len)
{
	/* global unicast only: not unique local, link-local and the like */
	if (net->family != 6 || (net->a[0] & 0xe0) != 0x20 || len == 0 || len > 128 || len <= s->plen)
		return;
	s->plen = len;
	for (int i = 0; i < 16; i++) {
		int bits = (int)len - 8 * i;
		s->prefix[i] = bits >= 8 ? net->a[i] : bits > 0 ? (uint8_t)(net->a[i] & (0xff << (8 - bits))) : 0;
	}
}

bool rl_wanaddr_snap_empty(const rl_wanaddr_snap *s)
{
	return !has_v4(s) && !s->plen;
}

bool rl_wanaddr_snap_eq(const rl_wanaddr_snap *a, const rl_wanaddr_snap *b)
{
	return !memcmp(a->v4, b->v4, 4) && a->plen == b->plen && !memcmp(a->prefix, b->prefix, 16);
}

void rl_wanaddr_encode(uint8_t rec[REC], int64_t ts, rl_wanaddr_reason reason, const rl_wanaddr_snap *s)
{
	memset(rec, 0, REC);
	rl_le_put32(rec, (uint32_t)ts);
	rec[4] = (uint8_t)reason;
	rec[5] = s->plen;
	memcpy(rec + 8, s->v4, 4);
	memcpy(rec + 12, s->prefix, 16);
}

bool rl_wanaddr_decode(const uint8_t rec[REC], int64_t *ts, rl_wanaddr_reason *reason, rl_wanaddr_snap *s)
{
	if (rec[4] < RL_WANADDR_REDIAL || rec[4] > RL_WANADDR_INITIAL || rec[5] > 128)
		return false;
	*ts = rl_series_ts(rec);
	*reason = (rl_wanaddr_reason)rec[4];
	memset(s, 0, sizeof(*s));
	memcpy(s->v4, rec + 8, 4);
	s->plen = rec[5];
	if (s->plen)
		memcpy(s->prefix, rec + 12, 16);
	return true;
}

const char *rl_wanaddr_reason_name(rl_wanaddr_reason r)
{
	switch (r) {
	case RL_WANADDR_REDIAL:
		return "redial";
	case RL_WANADDR_INITIAL:
		return "initial";
	default:
		return "changed";
	}
}

void rl_wanaddr_format(const rl_wanaddr_snap *s, char v4[RL_IP_STRLEN], char prefix[RL_WANADDR_PREFIX_STRLEN])
{
	rl_ip ip;
	v4[0] = prefix[0] = '\0';
	if (has_v4(s)) {
		memset(&ip, 0, sizeof(ip));
		ip.family = 4;
		memcpy(ip.a, s->v4, 4);
		rl_ip_format(&ip, v4);
	}
	if (s->plen) {
		char net[RL_IP_STRLEN];
		rl_ip_from_v6(s->prefix, &ip);
		rl_ip_format(&ip, net);
		snprintf(prefix, RL_WANADDR_PREFIX_STRLEN, "%s/%u", net, (unsigned)s->plen);
	}
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `scripts/agent-test.sh test_wanaddr`
Expected: `ok   record_format`、`ok   picking`，ctest `100% tests passed`。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/wanaddr.h openwrt/routelinkd/src/core/wanaddr.c openwrt/routelinkd/src/tests/test_wanaddr.c
git commit -m "feat(agent): WAN address records and how the address and prefix are picked"
```

---

### Task 2: core/wanaddr —— 变化判断（定稿等待、原因）

**Files:**
- Modify: `openwrt/routelinkd/src/core/wanaddr.h`（在 `/* ---- records ---- */` 之前加一节）
- Modify: `openwrt/routelinkd/src/core/wanaddr.c`（文件末尾追加）
- Test: `openwrt/routelinkd/src/tests/test_wanaddr.c`

**Interfaces:**
- Consumes: Task 1 的 `rl_wanaddr_snap`、`rl_wanaddr_snap_empty`、`rl_wanaddr_snap_eq`、`rl_wanaddr_encode`。
- Produces（Task 3、5 用）：
  - `typedef struct { rl_wanaddr_snap last; bool have_last; int64_t up_at; bool held; rl_wanaddr_snap pending; int64_t held_ts, held_until; rl_wanaddr_reason held_reason; } rl_wanaddr;`
  - `void rl_wanaddr_init(rl_wanaddr *w);`
  - `void rl_wanaddr_up(rl_wanaddr *w, int64_t now);`
  - `bool rl_wanaddr_observe(rl_wanaddr *w, const rl_wanaddr_snap *s, int64_t now, uint8_t rec[RL_SERIES_REC_SIZE]);`
  - `bool rl_wanaddr_tick(rl_wanaddr *w, int64_t now, uint8_t rec[RL_SERIES_REC_SIZE]);`
  - `bool rl_wanaddr_flush(rl_wanaddr *w, uint8_t rec[RL_SERIES_REC_SIZE]);`
  - `int64_t rl_wanaddr_due_in(const rl_wanaddr *w, int64_t now);`

- [ ] **Step 1: 写失败的测试**

在 `test_wanaddr.c` 的 `main` 之前加：

```c
static void first_record(void)
{
	rl_wanaddr w;
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	rl_wanaddr_init(&w);
	rl_wanaddr_snap none = snap(NULL, NULL, 0);
	T_ASSERT(!rl_wanaddr_observe(&w, &none, T0, rec)); /* the WAN is not up yet */
	T_EQ_I64(rl_wanaddr_due_in(&w, T0), -1);
	rl_wanaddr_snap a = snap("203.0.113.45", NULL, 0);
	T_ASSERT(!rl_wanaddr_observe(&w, &a, T0 + 5, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 5), RL_WANADDR_SETTLE);
	/* the prefix follows within the settle time: one record with both */
	rl_wanaddr_snap ab = snap("203.0.113.45", "2001:db8:1::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &ab, T0 + 20, rec));
	T_ASSERT(!rl_wanaddr_tick(&w, T0 + 5 + RL_WANADDR_SETTLE - 1, rec));
	T_ASSERT(rl_wanaddr_tick(&w, T0 + 5 + RL_WANADDR_SETTLE, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700000005 initial 203.0.113.45 2001:db8:1::/56");
	T_ASSERT(!rl_wanaddr_observe(&w, &ab, T0 + 200, rec)); /* unchanged */
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 200), -1);
}

/* A tracker whose last record holds 203.0.113.45 and 2001:db8:1::/56, first looked at T0. */
static void seeded(rl_wanaddr *w)
{
	uint8_t rec[RL_SERIES_REC_SIZE];
	rl_wanaddr_snap ab = snap("203.0.113.45", "2001:db8:1::", 56);
	rl_wanaddr_init(w);
	rl_wanaddr_observe(w, &ab, T0, rec);
	T_ASSERT(rl_wanaddr_flush(w, rec));
}

static void reasons(void)
{
	rl_wanaddr w;
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	seeded(&w);
	/* a redial: the IPv4 comes first, the prefix is missing for a while, then a new one arrives */
	rl_wanaddr_up(&w, T0 + 1000);
	rl_wanaddr_snap c = snap("198.51.100.7", NULL, 0);
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 1001, rec));
	rl_wanaddr_snap cd = snap("198.51.100.7", "2001:db8:2::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &cd, T0 + 1010, rec));
	T_ASSERT(rl_wanaddr_observe(&w, &cd, T0 + 1001 + RL_WANADDR_SETTLE, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700001001 redial 198.51.100.7 2001:db8:2::/56");
	/* the prefix goes missing (DHCPv6 not back yet): not a change */
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 2000, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 2000), -1);
	/* the IPv4 goes missing (only IPv6 is back): not a change either */
	rl_wanaddr_snap d = snap(NULL, "2001:db8:2::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &d, T0 + 2100, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 2100), -1);
	/* a new prefix hours after the WAN came up */
	rl_wanaddr_snap ce = snap("198.51.100.7", "2001:db8:3::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &ce, T0 + 9000, rec));
	T_ASSERT(rl_wanaddr_tick(&w, T0 + 9000 + RL_WANADDR_SETTLE, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700009000 changed 198.51.100.7 2001:db8:3::/56");
}

static void flaps_and_downs(void)
{
	rl_wanaddr w;
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	seeded(&w);
	rl_wanaddr_snap ab = snap("203.0.113.45", "2001:db8:1::", 56);
	rl_wanaddr_snap c = snap("198.51.100.7", "2001:db8:1::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 500, rec));
	/* back to the recorded addresses within the settle time: nothing is written */
	T_ASSERT(!rl_wanaddr_observe(&w, &ab, T0 + 510, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 510), -1);
	T_ASSERT(!rl_wanaddr_tick(&w, T0 + 600, rec));
	/* a change still settling when the WAN goes down is written at once */
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 700, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 700 + RL_WANADDR_SETTLE + 5), 0);
	T_ASSERT(rl_wanaddr_flush(&w, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700000700 changed 198.51.100.7 2001:db8:1::/56");
	T_ASSERT(!rl_wanaddr_flush(&w, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 800), -1);
}
```

`main` 里加：

```c
	T_RUN(first_record);
	T_RUN(reasons);
	T_RUN(flaps_and_downs);
```

- [ ] **Step 2: 运行，确认失败**

Run: `scripts/agent-test.sh test_wanaddr`
Expected: 编译失败，`unknown type name 'rl_wanaddr'`。

- [ ] **Step 3: 写实现**

`wanaddr.h` 里，在 `/* ---- records ---- */` 之前插入：

```c
/* ---- deciding what is recorded ---- */

typedef struct {
	rl_wanaddr_snap last; /* the newest record (zero before the first) */
	bool have_last;
	int64_t up_at; /* the WAN's latest ifup, or the first look at the addresses; INT64_MIN before either */
	bool held;     /* a change waits until held_until */
	rl_wanaddr_snap pending;
	int64_t held_ts, held_until;
	rl_wanaddr_reason held_reason;
} rl_wanaddr;

void rl_wanaddr_init(rl_wanaddr *w);
/* netifd's ifup of the WAN interface: changes seen in the next RL_WANADDR_SETTLE s come from a redial. */
void rl_wanaddr_up(rl_wanaddr *w, int64_t now);
/*
 * The addresses netifd reports now (all zero while the WAN is down). A missing IPv4 or prefix keeps the last
 * one. A change is held for RL_WANADDR_SETTLE s and recorded with the addresses at the end, at the time it
 * was first seen; going back to the recorded addresses in that time drops it. True when rec holds a record to
 * append.
 */
bool rl_wanaddr_observe(rl_wanaddr *w, const rl_wanaddr_snap *s, int64_t now, uint8_t rec[RL_SERIES_REC_SIZE]);
/* The held change once its settle time is over. */
bool rl_wanaddr_tick(rl_wanaddr *w, int64_t now, uint8_t rec[RL_SERIES_REC_SIZE]);
/* The held change right away (the WAN went down, shutdown, another data directory). */
bool rl_wanaddr_flush(rl_wanaddr *w, uint8_t rec[RL_SERIES_REC_SIZE]);
/* Seconds until the held change is due (0 when it is), -1 when nothing is held. */
int64_t rl_wanaddr_due_in(const rl_wanaddr *w, int64_t now);
```

`wanaddr.c` 末尾追加：

```c
/* ---- deciding what is recorded ---- */

#define UP_UNKNOWN INT64_MIN

void rl_wanaddr_init(rl_wanaddr *w)
{
	memset(w, 0, sizeof(*w));
	w->up_at = UP_UNKNOWN;
}

void rl_wanaddr_up(rl_wanaddr *w, int64_t now)
{
	w->up_at = now;
}

/* s with its missing parts taken from the last record (they are often missing for a while during a redial). */
static void merge(const rl_wanaddr *w, const rl_wanaddr_snap *s, rl_wanaddr_snap *out)
{
	*out = *s;
	if (!w->have_last)
		return;
	if (!has_v4(out))
		memcpy(out->v4, w->last.v4, 4);
	if (!out->plen) {
		out->plen = w->last.plen;
		memcpy(out->prefix, w->last.prefix, 16);
	}
}

bool rl_wanaddr_observe(rl_wanaddr *w, const rl_wanaddr_snap *s, int64_t now, uint8_t rec[REC])
{
	if (!rl_wanaddr_snap_empty(s)) {
		rl_wanaddr_snap m;
		if (w->up_at == UP_UNKNOWN)
			w->up_at = now; /* the daemon just started: what changed meanwhile most likely came with a redial */
		merge(w, s, &m);
		bool same = w->have_last && rl_wanaddr_snap_eq(&m, &w->last);
		if (w->held) {
			w->pending = m;
			if (same)
				w->held = false; /* back to the recorded addresses */
		} else if (!same) {
			w->held = true;
			w->pending = m;
			w->held_ts = now;
			w->held_until = now + RL_WANADDR_SETTLE;
			w->held_reason = !w->have_last                         ? RL_WANADDR_INITIAL
					 : now - w->up_at <= RL_WANADDR_SETTLE ? RL_WANADDR_REDIAL
										: RL_WANADDR_CHANGED;
		}
	}
	return rl_wanaddr_tick(w, now, rec);
}

bool rl_wanaddr_tick(rl_wanaddr *w, int64_t now, uint8_t rec[REC])
{
	return w->held && now >= w->held_until && rl_wanaddr_flush(w, rec);
}

bool rl_wanaddr_flush(rl_wanaddr *w, uint8_t rec[REC])
{
	if (!w->held)
		return false;
	rl_wanaddr_encode(rec, w->held_ts, w->held_reason, &w->pending);
	w->last = w->pending;
	w->have_last = true;
	w->held = false;
	return true;
}

int64_t rl_wanaddr_due_in(const rl_wanaddr *w, int64_t now)
{
	if (!w->held)
		return -1;
	return w->held_until > now ? w->held_until - now : 0;
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `scripts/agent-test.sh test_wanaddr`
Expected: 五个用例都是 `ok`。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/wanaddr.h openwrt/routelinkd/src/core/wanaddr.c openwrt/routelinkd/src/tests/test_wanaddr.c
git commit -m "feat(agent): decide when a WAN address change is recorded and why"
```

---

### Task 3: core/wanaddr —— 重启后恢复和查询

**Files:**
- Modify: `openwrt/routelinkd/src/core/wanaddr.h`（`#endif` 之前加一节）
- Modify: `openwrt/routelinkd/src/core/wanaddr.c`（末尾追加）
- Test: `openwrt/routelinkd/src/tests/test_wanaddr.c`

**Interfaces:**
- Consumes: Task 1、2；`core/series.h` 的 `rl_series_open`、`rl_series_append`、`rl_series_commit`、`rl_series_scan`、`rl_series_newest`；`core/util.h` 的 `rl_range_ok`。
- Produces（Task 5、6 用）：
  - `int rl_wanaddr_load(rl_wanaddr *w, rl_series *s);`
  - `typedef struct { int64_t ts; rl_wanaddr_reason reason; rl_wanaddr_snap addr; } rl_wanaddr_item;`
  - `typedef struct { size_t n; rl_wanaddr_item *items; } rl_wanaddr_list;`
  - `int rl_wanaddr_query(rl_series *s, int64_t start, int64_t end, rl_wanaddr_list *out);`（0；-1 参数不对；-2 读文件出错）
  - `void rl_wanaddr_list_free(rl_wanaddr_list *l);`

- [ ] **Step 1: 写失败的测试**

在 `test_wanaddr.c` 的 `#define T0` 下面加：

```c
static char dir[64], path[128];

static void fresh(void)
{
	snprintf(dir, sizeof(dir), "/tmp/rl-wanaddr-XXXXXX");
	if (!mkdtemp(dir))
		abort();
	snprintf(path, sizeof(path), "%s/wan_addr", dir);
}
```

`main` 之前加：

```c
static void history(void)
{
	rl_wanaddr w;
	rl_wanaddr_list l;
	uint8_t rec[RL_SERIES_REC_SIZE];
	fresh();
	rl_series *s = rl_series_open(path, RL_WANADDR_KIND, NULL);
	T_ASSERT(s != NULL);
	rl_wanaddr_init(&w);
	T_EQ_I64(rl_wanaddr_load(&w, s), 0);
	rl_wanaddr_snap a = snap("203.0.113.45", NULL, 0), b = snap("198.51.100.7", "2001:db8:2::", 56);
	rl_wanaddr_encode(rec, T0, RL_WANADDR_INITIAL, &a);
	T_EQ_I64(rl_series_append(s, rec), 0);
	rl_wanaddr_encode(rec, T0 + 100, RL_WANADDR_REDIAL, &b);
	T_EQ_I64(rl_series_append(s, rec), 0);
	T_EQ_I64(rl_series_commit(s), 0);
	rl_series_close(s);

	/* after a restart the newest record is the baseline: the same addresses are no change */
	s = rl_series_open(path, RL_WANADDR_KIND, NULL);
	rl_wanaddr_init(&w);
	T_EQ_I64(rl_wanaddr_load(&w, s), 1);
	T_ASSERT(!rl_wanaddr_observe(&w, &b, T0 + 200, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 200), -1);

	T_EQ_I64(rl_wanaddr_query(s, T0, T0 + 101, &l), 0);
	T_EQ_U64(l.n, 2);
	T_EQ_I64(l.items[0].ts, T0 + 100); /* newest first */
	T_EQ_I64(l.items[0].reason, RL_WANADDR_REDIAL);
	T_ASSERT(rl_wanaddr_snap_eq(&l.items[0].addr, &b));
	T_EQ_I64(l.items[1].reason, RL_WANADDR_INITIAL);
	rl_wanaddr_list_free(&l);
	T_EQ_I64(rl_wanaddr_query(s, T0 + 1, T0 + 100, &l), 0);
	T_EQ_U64(l.n, 0);
	rl_wanaddr_list_free(&l);
	T_EQ_I64(rl_wanaddr_query(s, T0, T0, &l), -1);
	T_EQ_I64(rl_wanaddr_query(s, 0, RL_WANADDRQ_MAX_RANGE + 1, &l), -1);
	T_EQ_I64(rl_wanaddr_query(NULL, T0, T0 + 1, &l), 0); /* not opened: nothing */
	T_EQ_U64(l.n, 0);
	rl_wanaddr_list_free(&l);

	/* at most RL_WANADDRQ_MAX_ITEMS, the newest ones (pending records count too) */
	for (int i = 0; i < RL_WANADDRQ_MAX_ITEMS + 5; i++) {
		rl_wanaddr_encode(rec, T0 + 1000 + i, RL_WANADDR_CHANGED, &a);
		rl_series_append(s, rec);
	}
	T_EQ_I64(rl_wanaddr_query(s, T0, T0 + 100000, &l), 0);
	T_EQ_U64(l.n, RL_WANADDRQ_MAX_ITEMS);
	T_EQ_I64(l.items[0].ts, T0 + 1000 + RL_WANADDRQ_MAX_ITEMS + 4);
	T_EQ_I64(l.items[RL_WANADDRQ_MAX_ITEMS - 1].ts, T0 + 1005);
	rl_wanaddr_list_free(&l);
	rl_series_close(s);
}
```

`main` 里加 `T_RUN(history);`。

- [ ] **Step 2: 运行，确认失败**

Run: `scripts/agent-test.sh test_wanaddr`
Expected: 编译失败，`implicit declaration of function 'rl_wanaddr_load'`。

- [ ] **Step 3: 写实现**

`wanaddr.h` 的 `#endif` 之前加：

```c
/* ---- restart and query ---- */

/* Seeds the tracker with the newest record of s (after a restart). 1 when there was one, else 0. */
int rl_wanaddr_load(rl_wanaddr *w, rl_series *s);

typedef struct {
	int64_t ts;
	rl_wanaddr_reason reason;
	rl_wanaddr_snap addr;
} rl_wanaddr_item;

typedef struct {
	size_t n;
	rl_wanaddr_item *items; /* newest first, at most RL_WANADDRQ_MAX_ITEMS */
} rl_wanaddr_list;

/*
 * Records with start <= ts < end (disk and pending), newest first. s may be NULL (nothing recorded yet).
 * 0; -1 for an invalid range (rl_range_ok, RL_WANADDRQ_MAX_RANGE); -2 when the file cannot be read.
 */
int rl_wanaddr_query(rl_series *s, int64_t start, int64_t end, rl_wanaddr_list *out);
void rl_wanaddr_list_free(rl_wanaddr_list *l);
```

`wanaddr.c` 末尾追加：

```c
/* ---- restart and query ---- */

typedef struct {
	uint8_t rec[REC];
	bool found;
} last_ctx;

static bool last_cb(const uint8_t *rec, void *ctx)
{
	last_ctx *l = ctx;
	memcpy(l->rec, rec, REC);
	l->found = true;
	return true;
}

int rl_wanaddr_load(rl_wanaddr *w, rl_series *s)
{
	int64_t newest = rl_series_newest(s), ts;
	last_ctx l = { .found = false };
	rl_wanaddr_reason reason;
	rl_wanaddr_snap snap;
	if (newest == INT64_MIN)
		return 0;
	rl_series_scan(s, newest, newest + 1, last_cb, &l);
	if (!l.found || !rl_wanaddr_decode(l.rec, &ts, &reason, &snap))
		return 0;
	w->last = snap;
	w->have_last = true;
	return 1;
}

typedef struct {
	rl_wanaddr_item *ring; /* the newest RL_WANADDRQ_MAX_ITEMS so far */
	size_t n, next;
} query_ctx;

static bool query_cb(const uint8_t *rec, void *ctx)
{
	query_ctx *q = ctx;
	rl_wanaddr_item it;
	if (!rl_wanaddr_decode(rec, &it.ts, &it.reason, &it.addr))
		return true;
	q->ring[q->next] = it;
	q->next = (q->next + 1) % RL_WANADDRQ_MAX_ITEMS;
	if (q->n < RL_WANADDRQ_MAX_ITEMS)
		q->n++;
	return true;
}

int rl_wanaddr_query(rl_series *s, int64_t start, int64_t end, rl_wanaddr_list *out)
{
	out->n = 0;
	out->items = NULL;
	if (!rl_range_ok(start, end, RL_WANADDRQ_MAX_RANGE))
		return -1;
	if (!s)
		return 0;
	query_ctx q = { .ring = calloc(RL_WANADDRQ_MAX_ITEMS, sizeof(rl_wanaddr_item)) };
	if (!q.ring)
		abort();
	if (rl_series_scan(s, start, end, query_cb, &q) != 0) {
		free(q.ring);
		return -2;
	}
	out->items = malloc((q.n ? q.n : 1) * sizeof(rl_wanaddr_item));
	if (!out->items)
		abort();
	/* newest first: back from the slot before next */
	for (size_t i = 0; i < q.n; i++)
		out->items[i] = q.ring[(q.next + RL_WANADDRQ_MAX_ITEMS - 1 - i) % RL_WANADDRQ_MAX_ITEMS];
	out->n = q.n;
	free(q.ring);
	return 0;
}

void rl_wanaddr_list_free(rl_wanaddr_list *l)
{
	free(l->items);
	l->items = NULL;
	l->n = 0;
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `scripts/agent-test.sh test_wanaddr`
Expected: 六个用例都是 `ok`。再跑全部：`scripts/agent-test.sh`，Expected: `100% tests passed`（`-Werror` 下没有新警告）。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/wanaddr.h openwrt/routelinkd/src/core/wanaddr.c openwrt/routelinkd/src/tests/test_wanaddr.c
git commit -m "feat(agent): WAN address history survives restarts and answers range queries"
```

---

### Task 4: 事件类型 `wan_address`

**Files:**
- Modify: `openwrt/routelinkd/src/core/events.h:31-32`
- Modify: `openwrt/routelinkd/src/core/events.c:25-34`
- Test: `openwrt/routelinkd/src/tests/test_events.c:92-101`

**Interfaces:**
- Produces: `RL_EV_WAN_ADDRESS`（= 16，名 `"wan_address"`，`a` = `rl_wanaddr_reason` 的 1 或 2）。G 追加在它之后。

- [ ] **Step 1: 写失败的测试**

`test_events.c` 的 `names()` 末尾（`T_EQ_STR(rl_event_name(RL_EV_WIFI_DISCONNECT), …);` 之后）加：

```c
	T_EQ_I64(RL_EV_WAN_ADDRESS, 16);
	T_EQ_STR(rl_event_name(RL_EV_WAN_ADDRESS), "wan_address");
	T_EQ_I64(rl_event_parse("wan_address"), RL_EV_WAN_ADDRESS);
```

- [ ] **Step 2: 运行，确认失败**

Run: `scripts/agent-test.sh test_events`
Expected: 编译失败，`'RL_EV_WAN_ADDRESS' undeclared`。

- [ ] **Step 3: 写实现**

`events.h` 里 `RL_EV_LIMIT_APPLIED` 那一行之后、`RL_EV_TYPE_END` 之前插入：

```c
	RL_EV_WAN_ADDRESS,     /* a = rl_wanaddr_reason (1 after a redial, 2 while up): core/wanaddr recorded a change */
```

`events.c` 的 `NAMES` 表里 `[RL_EV_LIMIT_APPLIED] = "limit_applied",` 之后加：

```c
	[RL_EV_WAN_ADDRESS] = "wan_address",
```

- [ ] **Step 4: 运行，确认通过**

Run: `scripts/agent-test.sh test_events`
Expected: `ok   names`，其余用例照旧通过。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/core/events.h openwrt/routelinkd/src/core/events.c openwrt/routelinkd/src/tests/test_events.c
git commit -m "feat(agent): wan_address event type"
```

---

### Task 5: 守护进程接入（netinfo 取地址，daemon 比较、写入、提交、清理）

`sys/` 不在宿主机单测里（`RL_TESTS=ON` 只构建 `core`），这一任务的检查是用 OpenWrt SDK 编译通过，行为在 Task 7 的集成测试里验证。

**Files:**
- Modify: `openwrt/routelinkd/src/sys/netinfo.h`
- Modify: `openwrt/routelinkd/src/sys/netinfo.c`
- Modify: `openwrt/routelinkd/src/sys/daemon.h`
- Modify: `openwrt/routelinkd/src/sys/daemon.c`

**Interfaces:**
- Consumes: Task 1–4 的全部 `rl_wanaddr_*`、`RL_EV_WAN_ADDRESS`。
- Produces（Task 6 用）：`rl_netinfo.wan_addr`；`rl_daemon` 的 `rl_series *wan_addrs`、`rl_wanaddr wan_track`、`struct uloop_timeout wan_addr_timer`；`RL_RESET_WAN = 64`。

- [ ] **Step 1: netinfo 取 WAN 地址**

`netinfo.h`：在 `#include "core/classify.h"` 下面加 `#include "core/wanaddr.h"`；`rl_netinfo` 结构里 `int gw_scope;` 之后加：

```c
	/* the WAN's public IPv4 and delegated IPv6 prefix for core/wanaddr; zero while no WAN interface is up */
	rl_wanaddr_snap wan_addr;
```

`netinfo.c`：

1. 接口字段加 `ipv6-prefix`（委派来的前缀；已有的 `ipv6-prefix-assignment` 是分给 LAN 的）：

```c
enum { IF_NAME, IF_UP, IF_L3, IF_V4, IF_V6, IF_V6PFX, IF_V6DEL, IF_ROUTE, __IF_MAX };
static const struct blobmsg_policy if_policy[__IF_MAX] = {
	[IF_NAME] = { "interface", BLOBMSG_TYPE_STRING },
	[IF_UP] = { "up", BLOBMSG_TYPE_BOOL },
	[IF_L3] = { "l3_device", BLOBMSG_TYPE_STRING },
	[IF_V4] = { "ipv4-address", BLOBMSG_TYPE_ARRAY },
	[IF_V6] = { "ipv6-address", BLOBMSG_TYPE_ARRAY },
	[IF_V6PFX] = { "ipv6-prefix-assignment", BLOBMSG_TYPE_ARRAY },
	[IF_V6DEL] = { "ipv6-prefix", BLOBMSG_TYPE_ARRAY },
	[IF_ROUTE] = { "route", BLOBMSG_TYPE_ARRAY },
};
```

2. `dump_ctx` 加一个字段：

```c
typedef struct {
	rl_netinfo *ni;
	zone_map zones;
	bool ok;
	bool v4_default; /* ni->wan_addr.v4 came from the interface with the IPv4 default route */
} dump_ctx;
```

3. 在 `add_addrs` 之后加：

```c
/* An interface of a WAN zone, or one netifd made for it ("wan_6": the DHCPv6 of a PPPoE WAN). */
static bool wan_member(const zone_map *m, const char *name)
{
	char base[RL_IFACE_NAMELEN];
	size_t n = strlen(name);
	if (zone_kind(m, name) == 1)
		return true;
	if (n < 3 || n - 2 >= sizeof(base) || name[n - 2] != '_' || (name[n - 1] != '4' && name[n - 1] != '6'))
		return false;
	memcpy(base, name, n - 2);
	base[n - 2] = '\0';
	return zone_kind(m, base) == 1;
}

static bool first_v4(struct blob_attr *list, rl_ip *out)
{
	struct blob_attr *cur;
	int rem;
	blobmsg_for_each_attr(cur, list, rem) {
		struct blob_attr *tb[__A_MAX];
		blobmsg_parse(addr_policy, __A_MAX, tb, blobmsg_data(cur), blobmsg_len(cur));
		if (tb[A_ADDR] && rl_ip_parse(blobmsg_get_string(tb[A_ADDR]), out) && out->family == 4)
			return true;
	}
	return false;
}

/* The WAN's IPv4 (the interface with the IPv4 default route wins over the others) and delegated prefixes. */
static void wan_addrs(dump_ctx *d, struct blob_attr **tb)
{
	rl_wanaddr_snap *s = &d->ni->wan_addr;
	struct blob_attr *cur;
	int rem;
	rl_ip ip, gw;
	if (tb[IF_V4] && first_v4(tb[IF_V4], &ip)) {
		bool v4_default = default_nexthop(tb[IF_ROUTE], 4, &gw);
		rl_wanaddr_set_v4(s, &ip, v4_default && !d->v4_default);
		d->v4_default |= v4_default;
	}
	if (tb[IF_V6DEL])
		blobmsg_for_each_attr(cur, tb[IF_V6DEL], rem) {
			struct blob_attr *at[__A_MAX];
			blobmsg_parse(addr_policy, __A_MAX, at, blobmsg_data(cur), blobmsg_len(cur));
			if (!at[A_ADDR] || !at[A_MASK] || !rl_ip_parse(blobmsg_get_string(at[A_ADDR]), &ip))
				continue;
			uint32_t len = blobmsg_get_u32(at[A_MASK]);
			if (len <= 128)
				rl_wanaddr_offer_prefix(s, &ip, (uint8_t)len);
		}
}
```

4. `dump_cb` 里，在 `if (kind == 1) { ni->has_wan = true; … }` 这一块之后、`if (!up || !l3) continue;` 之前加：

```c
		if (up && wan_member(&d->zones, name))
			wan_addrs(d, tb);
```

- [ ] **Step 2: daemon.h**

`#include "core/store.h"` 之后加 `#include "core/wanaddr.h"`。`rl_reset_scope` 里 `RL_RESET_DNS = 32, …` 之后加：

```c
	RL_RESET_WAN = 64,     /* WAN address history ("all" only) */
```

`rl_daemon` 结构里 `struct ubus_event_handler wan_ev;` 之后加：

```c
	/* WAN address history (gateway role) */
	rl_series *wan_addrs; /* opened with the data files; NULL when it cannot be */
	rl_wanaddr wan_track;
	struct uloop_timeout wan_addr_timer; /* the held change's settle time */
```

`rl_daemon_storage` 的注释改为 `/* Bytes of every data file (traffic, signal, latency, WAN addresses, DNS log, destinations). */`。

- [ ] **Step 3: daemon.c —— 记录、检查、定时器**

在 `detect_probe()` 之后、`/* netifd's ifup / ifdown: … */` 注释之前插入：

```c
/* ---- WAN address history (gateway role) ---- */

static void wan_addr_record(rl_daemon *d, const uint8_t rec[RL_SERIES_REC_SIZE])
{
	int64_t ts;
	rl_wanaddr_reason reason;
	rl_wanaddr_snap s;
	char v4[RL_IP_STRLEN], prefix[RL_WANADDR_PREFIX_STRLEN];
	if (!rl_wanaddr_decode(rec, &ts, &reason, &s))
		return;
	if (!d->wan_addrs || rl_series_append(d->wan_addrs, rec) != 0) {
		syslog(LOG_WARNING, "WAN address change not recorded (the clock went back?)");
		return;
	}
	rl_wanaddr_format(&s, v4, prefix);
	syslog(LOG_INFO, "WAN address %s, prefix %s (%s)", v4[0] ? v4 : "none", prefix[0] ? prefix : "none",
	       rl_wanaddr_reason_name(reason));
	/* the first record of an empty history is not a change: no event for the timeline */
	if (reason != RL_WANADDR_INITIAL)
		event(d, RL_EV_WAN_ADDRESS, RL_EV_NO_DEV, reason);
}

static void wan_addr_arm(rl_daemon *d)
{
	int64_t due = rl_wanaddr_due_in(&d->wan_track, rl_daemon_now());
	if (due >= 0)
		uloop_timeout_set(&d->wan_addr_timer, (int)(due * 1000 + 500));
	else
		uloop_timeout_cancel(&d->wan_addr_timer);
}

/* After every network refresh: the WAN's addresses now (gateway role, trusted clock). */
static void wan_addr_check(rl_daemon *d)
{
	uint8_t rec[RL_SERIES_REC_SIZE];
	if (!d->role.gateway || !d->synced || !d->wan_addrs)
		return;
	if (rl_wanaddr_observe(&d->wan_track, &d->net.wan_addr, rl_daemon_now(), rec))
		wan_addr_record(d, rec);
	wan_addr_arm(d);
}

static void wan_addr_timer_cb(struct uloop_timeout *t)
{
	rl_daemon *d = container_of(t, rl_daemon, wan_addr_timer);
	uint8_t rec[RL_SERIES_REC_SIZE];
	if (rl_wanaddr_tick(&d->wan_track, rl_daemon_now(), rec))
		wan_addr_record(d, rec);
	wan_addr_arm(d);
}

/* A change still settling is written now: the WAN went down, the daemon stops, the data moves. */
static void wan_addr_flush(rl_daemon *d)
{
	uint8_t rec[RL_SERIES_REC_SIZE];
	if (rl_wanaddr_flush(&d->wan_track, rec))
		wan_addr_record(d, rec);
	uloop_timeout_cancel(&d->wan_addr_timer);
}
```

- [ ] **Step 4: daemon.c —— netifd 事件**

把 `on_netifd_event` 换成：

```c
/*
 * netifd's ifup / ifdown: WAN events for the outage cause, the event log and the address history, then a
 * fresh network view. ifupdate (addresses changed, where netifd sends it) only refreshes the view.
 */
static void on_netifd_event(struct ubus_context *ctx, struct ubus_event_handler *ev, const char *type,
			    struct blob_attr *msg)
{
	rl_daemon *d = container_of(ev, rl_daemon, wan_ev);
	enum { N_ACTION, N_IFACE, __N_MAX };
	static const struct blobmsg_policy policy[__N_MAX] = {
		[N_ACTION] = { "action", BLOBMSG_TYPE_STRING },
		[N_IFACE] = { "interface", BLOBMSG_TYPE_STRING },
	};
	struct blob_attr *tb[__N_MAX];
	blobmsg_parse(policy, __N_MAX, tb, blob_data(msg), blob_len(msg));
	if (!tb[N_ACTION] || !tb[N_IFACE])
		return;
	const char *action = blobmsg_get_string(tb[N_ACTION]), *iface = blobmsg_get_string(tb[N_IFACE]);
	bool up = !strcmp(action, "ifup"), update = !strcmp(action, "ifupdate");
	if (!up && !update && strcmp(action, "ifdown"))
		return;
	if (!update && d->role.gateway && d->wan_iface[0] && !strcmp(iface, d->wan_iface) && d->wan_state != up) {
		int64_t now = rl_daemon_now();
		d->wan_state = up;
		rl_outage_wan(&d->outage, up, now);
		event(d, up ? RL_EV_WAN_UP : RL_EV_WAN_DOWN, RL_EV_NO_DEV, 0);
		syslog(LOG_INFO, "WAN interface %s is %s", iface, up ? "up" : "down");
		if (up)
			rl_wanaddr_up(&d->wan_track, now);
		else
			wan_addr_flush(d); /* a change still settling belongs before the redial */
	}
	/* addresses, routes and the next hop changed: refresh soon (not from within a ubus callback) */
	if (!d->names_timer.pending || uloop_timeout_remaining64(&d->names_timer) > 1000)
		uloop_timeout_set(&d->names_timer, 1000);
}
```

- [ ] **Step 5: daemon.c —— 刷新后比较**

`names_timer_cb` 的成功分支末尾：

```c
		} else {
			rl_control_check(d);
		}
		wan_addr_check(d);
	}
	rl_names_refresh(d->neigh, d->devs, rl_daemon_now());
```

- [ ] **Step 6: daemon.c —— 占用、提交、清理**

`latency_bytes()` 之后加：

```c
static uint64_t wan_addr_bytes(const rl_daemon *d)
{
	return d->wan_addrs ? rl_series_bytes(d->wan_addrs) : 0;
}
```

`rl_daemon_storage` 改为：

```c
uint64_t rl_daemon_storage(const rl_daemon *d)
{
	return rl_store_bytes(d->store) + signal_bytes(d) + latency_bytes(d) + wan_addr_bytes(d) +
	       (d->visits ? rl_visits_bytes(d->visits) : 0);
}
```

`rl_daemon_commit` 里，延迟三个文件的提交之后加：

```c
	if (d->wan_addrs && rl_series_commit(d->wan_addrs) != 0)
		rc = -1;
```

同一函数每日清理的部分，在 `/* latency at most 7/32 … */` 那一块之后加：

```c
		/* WAN addresses at most 1/64: a few records a month, the limit only guards against a flapping line */
		if (d->wan_addrs)
			rl_series_compact(d->wan_addrs, now - (int64_t)RL_WANADDR_KEEP_DAYS * 86400, d->max_bytes / 64);
```

并把下一行的 `sig` 改为：

```c
		uint64_t sig = signal_bytes(d) + latency_bytes(d) + wan_addr_bytes(d) +
			       (d->visits ? rl_visits_bytes(d->visits) : 0);
```

- [ ] **Step 7: daemon.c —— 清空、打开、关闭、启动、重载、退出**

`rl_daemon_reset` 里 `if ((scope & RL_RESET_DNS) && d->visits) …` 之后加：

```c
	/* the tracker keeps the latest addresses: nothing is recorded until they change */
	if ((scope & RL_RESET_WAN) && d->wan_addrs)
		rl_series_reset(d->wan_addrs);
```

`open_data` 里，`visits` 那一块之后、`compute_limits(d);` 之前加：

```c
	bool bad_wan = false;
	rl_wanaddr_init(&d->wan_track);
	snprintf(path, sizeof(path), "%s/wan_addr", d->cfg.data_dir);
	d->wan_addrs = rl_series_open(path, RL_WANADDR_KIND, &bad_wan);
	if (!d->wan_addrs) {
		syslog(LOG_ERR, "cannot open the WAN address history in %s", d->cfg.data_dir);
	} else {
		if (bad_wan) {
			syslog(LOG_WARNING, "a damaged WAN address history was replaced");
			event(d, RL_EV_DATA_RECOVERED, RL_EV_NO_DEV, 0);
		}
		rl_wanaddr_load(&d->wan_track, d->wan_addrs);
	}
```

`close_data` 改为：

```c
static void close_data(rl_daemon *d)
{
	rl_store_close(d->store);
	rl_events_close(d->events);
	rl_visits_close(d->visits);
	rl_series_close(d->wan_addrs);
	d->store = NULL;
	d->events = NULL;
	d->visits = NULL;
	d->wan_addrs = NULL;
}
```

`rl_daemon_init` 里设置定时器回调的那几行后面加 `d->wan_addr_timer.cb = wan_addr_timer_cb;`。

`rl_daemon_reload` 换数据目录的分支里，`stop_probe(d, true);` 之后、`rl_daemon_commit(d, true);` 之前加 `wan_addr_flush(d);`。

`rl_daemon_shutdown` 里，`stop_probe(d, false);` 之后、`rl_daemon_commit(d, true);` 之前加：

```c
	wan_addr_flush(d); /* a change still settling is kept */
```

- [ ] **Step 8: 编译**

Run: `scripts/agent-build.sh 24.10.8 x86_64`
Expected: 成功，`openwrt/out/24.10.8/x86_64/` 下有新的 `routelinkd_*.ipk`；编译输出里没有 `warning`（`-Werror` 下有警告会直接失败）。再跑 `scripts/agent-test.sh`，Expected: `100% tests passed`。

- [ ] **Step 9: 提交**

```bash
git add openwrt/routelinkd/src/sys/netinfo.h openwrt/routelinkd/src/sys/netinfo.c openwrt/routelinkd/src/sys/daemon.h openwrt/routelinkd/src/sys/daemon.c
git commit -m "feat(agent): record the WAN's address and prefix changes in wan_addr"
```

---

### Task 6: ubus 方法 `wan_addresses`、能力、ACL

**Files:**
- Modify: `openwrt/routelinkd/src/sys/api.c`
- Modify: `openwrt/routelinkd/files/routelink.acl.json`

**Interfaces:**
- Consumes: Task 3 的 `rl_wanaddr_query`、`rl_wanaddr_list_free`、`rl_wanaddr_format`、`rl_wanaddr_reason_name`；Task 5 的 `D->wan_addrs`、`RL_RESET_WAN`。
- Produces: ubus `routelink wan_addresses {start, end}`（§1.2）；`info.capabilities` 里的 `"wan_addresses"`。

- [ ] **Step 1: 能力**

`api.c` 第 18 行换成（保持一行，G 的计划按整行替换它）：

```c
static const char *const CAPABILITIES[] = { "traffic", "wifi", "latency", "speedtest", "limits", "quotas", "dns", "notify", "mqtt", "wan_addresses" };
```

- [ ] **Step 2: 方法**

在 `m_outages` 之后、`/* ---- router-side speed test ---- */` 之前加：

```c
/* ---- WAN address history (gateway role) ---- */

enum { WA_START, WA_END, __WA_MAX };
static const struct blobmsg_policy wan_addresses_policy[__WA_MAX] = {
	[WA_START] = { "start", BLOBMSG_CAST_INT64 },
	[WA_END] = { "end", BLOBMSG_CAST_INT64 },
};

static int m_wan_addresses(struct ubus_context *ctx, struct ubus_object *obj, struct ubus_request_data *req,
			   const char *method, struct blob_attr *msg)
{
	struct blob_attr *tb[__WA_MAX];
	rl_wanaddr_list l;
	blobmsg_parse(wan_addresses_policy, __WA_MAX, tb, blob_data(msg), blob_len(msg));
	if (!tb[WA_START] || !tb[WA_END])
		return UBUS_STATUS_INVALID_ARGUMENT;
	int rc = rl_wanaddr_query(D->wan_addrs, get_i64(tb[WA_START], 0), get_i64(tb[WA_END], 0), &l);
	if (rc == -1)
		return UBUS_STATUS_INVALID_ARGUMENT;
	if (rc != 0)
		return UBUS_STATUS_UNKNOWN_ERROR;

	blob_buf_init(&b, 0);
	void *list = blobmsg_open_array(&b, "records");
	for (size_t i = 0; i < l.n; i++) {
		const rl_wanaddr_item *it = &l.items[i];
		char v4[RL_IP_STRLEN], prefix[RL_WANADDR_PREFIX_STRLEN];
		rl_wanaddr_format(&it->addr, v4, prefix);
		void *e = blobmsg_open_table(&b, NULL);
		blobmsg_add_u64(&b, "ts", (uint64_t)it->ts);
		blobmsg_add_string(&b, "reason", rl_wanaddr_reason_name(it->reason));
		if (v4[0])
			blobmsg_add_string(&b, "ipv4", v4);
		if (prefix[0])
			blobmsg_add_string(&b, "prefix", prefix);
		blobmsg_close_table(&b, e);
	}
	blobmsg_close_array(&b, list);
	rl_wanaddr_list_free(&l);
	return ubus_send_reply(ctx, req, b.head);
}
```

`methods[]` 里 `UBUS_METHOD("outages", m_outages, outages_policy),` 之后加：

```c
	UBUS_METHOD("wan_addresses", m_wan_addresses, wan_addresses_policy),
```

`m_reset` 的 `"all"` 分支改为：

```c
		scope = RL_RESET_TRAFFIC | RL_RESET_EVENTS | RL_RESET_DEVICES | RL_RESET_SIGNAL | RL_RESET_LATENCY |
			RL_RESET_DNS | RL_RESET_WAN;
```

- [ ] **Step 3: ACL**

`routelink.acl.json` 的 read ubus 列表里，`"outages"` 之后加 `"wan_addresses"`：

```json
				"routelink": [ "info", "devices", "live", "history", "summary", "events", "stations", "signal", "survey", "latency", "outages", "wan_addresses", "speedtest_status", "quotas", "destinations", "dns", "notify_status", "mqtt_status" ]
```

- [ ] **Step 4: 编译**

Run: `scripts/agent-build.sh 24.10.8 x86_64`
Expected: 成功，没有警告。

- [ ] **Step 5: 提交**

```bash
git add openwrt/routelinkd/src/sys/api.c openwrt/routelinkd/files/routelink.acl.json
git commit -m "feat(agent): wan_addresses method and capability"
```

---

### Task 7: 插件集成测试

**Files:**
- Create: `test/agent/wan-addresses.agent.ts`

**Interfaces:**
- Consumes: Task 4–6 的 ubus 行为（§1.2）。

- [ ] **Step 1: 起一个自己的测试路由器，装上这一版插件**

```bash
export TMP=E:/tmp/routelink-f TEMP=E:/tmp/routelink-f
RL_AGENT_NAME=rl-f RL_AGENT_NET=60 RL_AGENT_PORT=18480 scripts/agent-router.sh up
scripts/agent-build.sh 24.10.8 x86_64
RL_AGENT_NAME=rl-f scripts/agent-dev-install.sh
```

Expected: `rl-f-owrt` 运行中，LuCI 在 `http://127.0.0.1:18480`；`docker exec rl-f-owrt ubus call routelink info` 的 `capabilities` 里有 `wan_addresses`。

顺便确认一次 netifd 发哪些事件（写进执行记录，对应 §0.1）：开一个终端 `MSYS_NO_PATHCONV=1 docker exec rl-f-owrt ubus listen network.interface`，另一个终端 `MSYS_NO_PATHCONV=1 docker exec rl-f-owrt ifup wan6`，记下出现的 `action`（有没有 `ifupdate`）。

- [ ] **Step 2: 写测试**

新建 `test/agent/wan-addresses.agent.ts`：

```ts
/**
 * Plan F (homelab borrowings): the WAN address history on the plugin test router. Moves the WAN to another
 * static address and gives wan6 a delegated prefix, then puts both back. Needs the plugin test router with
 * this build of the plugin (scripts/agent-router.sh, scripts/agent-dev-install.sh).
 *
 * Another router instance (RL_AGENT_NAME / RL_AGENT_NET / RL_AGENT_PORT in the scripts): set ROUTER_URL,
 * ROUTER_CONTAINER and RL_AGENT_NET.
 */
import { execFileSync } from 'node:child_process';

import { nodeHttpClient } from '../../src/api/http/node';
import { UbusSession } from '../../src/api/ubus/session';

const ROUTER_URL = process.env.ROUTER_URL ?? 'http://127.0.0.1:18280';
const ROUTER = process.env.ROUTER_CONTAINER ?? 'routelink-agent-owrt';
/** The WAN network is 172.<RL_AGENT_NET + 1>.0.0/24 with the router at .2 (scripts/agent-router.sh). */
const WAN_NET = Number(process.env.RL_AGENT_NET ?? 40) + 1;
const ALT_IP = `172.${WAN_NET}.0.3`;
const PREFIX = '2001:db8:41::/56';
/** core/wanaddr's settle time (60 s), the refresh after netifd's event and some slack. */
const WAIT_SECONDS = 90;

const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const sh = (cmd: string) =>
  execFileSync('docker', ['exec', ROUTER, 'sh', '-c', cmd], { env, encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

const session = new UbusSession(
  { http: nodeHttpClient, baseUrl: ROUTER_URL },
  { username: 'root', password: process.env.ROUTER_PASSWORD ?? 'routelink-test' },
);
const call = <T>(method: string, params?: Record<string, unknown>) => session.call<T>('routelink', method, params);

interface WanRecord {
  ts: number;
  reason: string;
  ipv4?: string;
  prefix?: string;
}

/** Polls `wan_addresses` from t0 until a record matches. */
async function waitForRecord(t0: number, match: (r: WanRecord) => boolean): Promise<WanRecord> {
  for (let i = 0; i < WAIT_SECONDS; i++) {
    const { records } = await call<{ records: WanRecord[] }>('wan_addresses', { start: t0, end: now() + 60 });
    const hit = records.find(match);
    if (hit) return hit;
    await sleep(1000);
  }
  throw new Error('timed out waiting for the WAN address record');
}

let savedIp = '';

beforeAll(async () => {
  const info = await call<{ capabilities: string[]; roles: string[] }>('info');
  expect(info.capabilities).toContain('wan_addresses');
  expect(info.roles).toContain('gateway');
  savedIp = sh('uci -q get network.wan.ipaddr');
});

afterAll(() => {
  sh(
    `uci set network.wan.ipaddr=${savedIp}; uci -q delete network.wan6.ip6prefix; uci commit network; ` +
      'ifup wan; ifup wan6; true',
  );
});

describe('routelinkd WAN address history', () => {
  it('records the new IPv4 address after the WAN comes back up, with a wan_address event', async () => {
    const t0 = now();
    sh(`uci set network.wan.ipaddr=${ALT_IP}; uci commit network; ifup wan`);
    const rec = await waitForRecord(t0, (r) => r.ipv4 === ALT_IP);
    expect(rec.reason).toBe('redial');
    expect(rec.ts).toBeGreaterThanOrEqual(t0);
    const ev = await call<{ events: { ts: number; type: string; value?: number }[] }>('events', {
      start: t0,
      end: now() + 1,
      types: ['wan_address'],
    });
    expect(ev.events[0]).toMatchObject({ type: 'wan_address', value: 1 });
    // written when the change settled, after the time the record carries
    expect(ev.events[0].ts).toBeGreaterThanOrEqual(rec.ts);
    expect(ev.events[0].ts - rec.ts).toBeLessThan(600);
  });

  it('records a delegated prefix that appears while the WAN stays up', async () => {
    // well past the settle time after the WAN came up in the test before: this is a change, not a redial
    await sleep(10_000);
    const t0 = now();
    sh(`uci set network.wan6.ip6prefix=${PREFIX}; uci commit network; ifup wan6`);
    const rec = await waitForRecord(t0, (r) => r.prefix === PREFIX);
    expect(rec.reason).toBe('changed');
    expect(rec.ipv4).toBe(ALT_IP); // unchanged, and still in the record
  });

  it('refuses a missing or reversed range', async () => {
    const t = now();
    await expect(call('wan_addresses', { start: t })).rejects.toThrow();
    await expect(call('wan_addresses', { start: t, end: t - 1 })).rejects.toThrow();
  });
});
```

- [ ] **Step 3: 运行**

Run:

```bash
ROUTER_URL=http://127.0.0.1:18480 ROUTER_CONTAINER=rl-f-owrt RL_AGENT_NET=60 npx jest -c jest.agent.config.js test/agent/wan-addresses.agent.ts
```

Expected: 3 个用例通过（每个地址变化约 61–65 秒）。如果第一个用例的 `reason` 是 `changed`：说明 `ifup` 先在原接口上改了地址再发 `ifdown`/`ifup`，用 Step 1 的 `ubus listen` 看事件顺序，把结论写进执行记录，再决定是改测试（先 `ifdown wan` 再改配置再 `ifup wan`）还是改 §0.3 的判断。

- [ ] **Step 4: 收拾测试路由器**

```bash
RL_AGENT_NAME=rl-f RL_AGENT_NET=60 RL_AGENT_PORT=18480 scripts/agent-router.sh down
```

- [ ] **Step 5: 提交**

```bash
git add test/agent/wan-addresses.agent.ts
git commit -m "test(agent): WAN address history on the plugin test router"
```

---

### Task 8: App 插件客户端

**Files:**
- Modify: `src/api/services/agent-diag.ts`
- Modify: `src/api/services/agent.ts:143-156`
- Test: `src/api/services/agent-diag.test.ts`

**Interfaces:**
- Consumes: ubus §1.2；`./agent-parse` 的 `list`、`num`、`obj`、`optional`；`./agent` 的 `AgentInfo` 类型。
- Produces（Task 9、11、12 用）：

```ts
export type WanAddressReason = 'redial' | 'changed' | 'initial';
export interface WanAddressRecord { ts: number; reason: WanAddressReason; ipv4?: string; prefix?: string }
export function parseWanAddresses(raw: unknown): WanAddressRecord[];
export async function agentWanAddresses(conn: RouterConnection, q: { start: number; end: number }): Promise<WanAddressRecord[]>;
export const hasWanAddresses: (info: Pick<AgentInfo, 'capabilities' | 'roles'>) => boolean;
// agent.ts: AgentEventType gains 'wan_address'
```

- [ ] **Step 1: 写失败的测试**

`agent-diag.test.ts`：import 列表加 `agentWanAddresses`、`hasWanAddresses`、`parseWanAddresses`，文件末尾加：

```ts
describe('WAN address history', () => {
  it('parses records newest first, unknown reasons as changed, missing parts as undefined', () => {
    expect(
      parseWanAddresses({
        records: [
          { ts: 100, reason: 'initial', ipv4: '198.51.100.23' },
          { ts: 300, reason: 'redial', ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' },
          { ts: 200, reason: '?', prefix: '2001:db8:2::/56' },
          { reason: 'redial' },
          'junk',
        ],
      }),
    ).toEqual([
      { ts: 300, reason: 'redial', ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' },
      { ts: 200, reason: 'changed', ipv4: undefined, prefix: '2001:db8:2::/56' },
      { ts: 100, reason: 'initial', ipv4: '198.51.100.23', prefix: undefined },
    ]);
    expect(parseWanAddresses(undefined)).toEqual([]);
  });

  it('asks for the range', async () => {
    const conn = new FixtureConnection().override('routelink.wan_addresses', ok({ records: [] }));
    await expect(agentWanAddresses(conn, { start: 1, end: 2 })).resolves.toEqual([]);
    expect(conn.calls.at(-1)).toMatchObject({ object: 'routelink', method: 'wan_addresses', params: { start: 1, end: 2 } });
  });

  it('needs the capability and the gateway role', () => {
    expect(hasWanAddresses({ capabilities: ['traffic', 'wan_addresses'], roles: ['gateway', 'ap'] })).toBe(true);
    expect(hasWanAddresses({ capabilities: ['traffic'], roles: ['gateway'] })).toBe(false);
    expect(hasWanAddresses({ capabilities: ['wan_addresses'], roles: ['ap'] })).toBe(false);
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/services/agent-diag.test.ts`
Expected: FAIL，`agentWanAddresses is not a function`（或 TS 报找不到导出）。

- [ ] **Step 3: 写实现**

`agent-diag.ts`：第一行 import 之后加 `import type { AgentInfo } from './agent';`，文件末尾加：

```ts
// ---- WAN address history (plugin 1.2.0, homelab plan F) ----

/** After the WAN came up again, changed while it stayed up, or the first record of the history. */
export type WanAddressReason = 'redial' | 'changed' | 'initial';

export interface WanAddressRecord {
  ts: number;
  reason: WanAddressReason;
  ipv4?: string;
  /** Delegated IPv6 prefix: "2001:db8:1::/56". */
  prefix?: string;
}

const WAN_REASONS: readonly WanAddressReason[] = ['redial', 'changed', 'initial'];

export function parseWanAddresses(raw: unknown): WanAddressRecord[] {
  return list(obj(raw).records)
    .map((x) => {
      const r = obj(x);
      return {
        ts: num(r.ts),
        reason: WAN_REASONS.includes(r.reason as WanAddressReason) ? (r.reason as WanAddressReason) : 'changed',
        ipv4: optional(r.ipv4),
        prefix: optional(r.prefix),
      };
    })
    .filter((r) => r.ts > 0)
    .sort((a, b) => b.ts - a.ts);
}

export async function agentWanAddresses(
  conn: RouterConnection,
  q: { start: number; end: number },
): Promise<WanAddressRecord[]> {
  return parseWanAddresses(await conn.call('routelink', 'wan_addresses', { start: q.start, end: q.end }));
}

/** The plugin records the WAN's addresses (1.2.0 on), which it only does as the gateway. */
export const hasWanAddresses = (info: Pick<AgentInfo, 'capabilities' | 'roles'>): boolean =>
  info.capabilities.includes('wan_addresses') && info.roles.includes('gateway');
```

`agent.ts` 的 `AgentEventType` 末尾改为：

```ts
  /** The WAN interface went down / came up (netifd), P3 */
  | 'wan_down'
  | 'wan_up'
  /** The WAN's address or prefix changed; value: 1 after a redial, 2 while up (plugin 1.2.0) */
  | 'wan_address';
```

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/api/services/agent-diag.test.ts src/api/services/agent.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
scripts/verify.sh src/api/services
git add src/api/services/agent-diag.ts src/api/services/agent-diag.test.ts src/api/services/agent.ts
git commit -m "feat(agent): app client for the WAN address history"
```

---

### Task 9: 演示路由器 + 契约测试

**Files:**
- Modify: `src/api/connection/demo/diag.ts`
- Modify: `src/api/connection/demo/agent.ts`
- Test: `src/api/connection/demo/diag.contract.test.ts`

**Interfaces:**
- Consumes: Task 8 的 `agentWanAddresses`、`hasWanAddresses`；`agentEvents`、`getAgentStatus`。
- Produces: 演示 `routelink.wan_addresses`；演示事件里的 `wan_address`；`DEMO_CAPABILITIES` 含 `'wan_addresses'`；`export function wanAddressRecords(ctx: Ctx)`、`export function wanAddressEvents(ctx: Ctx, from: number, to: number)`（`demo/diag.ts`）。

- [ ] **Step 1: 写失败的测试**

`diag.contract.test.ts`：import 改为

```ts
import { agentEvents, getAgentStatus, type AgentEventType } from '../../services/agent';
import {
  agentLatency,
  agentOutages,
  agentWanAddresses,
  hasWanAddresses,
  routerSpeedHistory,
  routerSpeedRun,
  startRouterSpeedtest,
} from '../../services/agent-diag';
```

在 `describe('demo plugin: router speed test', …)` 之前加：

```ts
describe('demo plugin: WAN address history', () => {
  it('has four changes in 30 days, newest first and ending with the WAN address now', async () => {
    const { conn, ap } = demo();
    const status = await getAgentStatus(conn);
    expect(status.state === 'ok' && hasWanAddresses(status.info)).toBe(true);
    // the AP records nothing: it is not the gateway
    const apStatus = await getAgentStatus(ap);
    expect(apStatus.state === 'ok' && hasWanAddresses(apStatus.info)).toBe(false);

    const month = await agentWanAddresses(conn, { start: now - 30 * 86_400, end: now });
    expect(month.map((r) => r.reason)).toEqual(['redial', 'changed', 'redial', 'redial']);
    expect(month[0]).toMatchObject({ ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' });
    const year = await agentWanAddresses(conn, { start: now - 365 * 86_400, end: now + 60 });
    expect(year).toHaveLength(5);
    expect(year.at(-1)).toMatchObject({ reason: 'initial' });

    const ev = await agentEvents(conn, { start: now - 30 * 86_400, end: now, types: ['wan_address'] });
    expect(ev.events.map((e) => e.value)).toEqual([1, 2, 1, 1]);
    expect(ev.events[0].ts - month[0].ts).toBe(60);
    await expect(agentWanAddresses(conn, { start: now, end: now })).rejects.toThrow();
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/api/connection/demo/diag.contract.test.ts`
Expected: FAIL（演示没有 `routelink.wan_addresses`：`METHOD_NOT_FOUND`，或能力里没有 `wan_addresses`）。

- [ ] **Step 3: 写演示实现**

`demo/diag.ts`：在 `wanEvents` 之后加：

```ts
// ---- WAN address history (plugin 1.2.0, homelab plan F) ----

type WanReason = 'redial' | 'changed' | 'initial';
interface DemoWanAddress {
  ts: number;
  reason: WanReason;
  ipv4: string;
  prefix: string;
}

/** Days ago and time of day (UTC seconds) of the demo's address changes; the last is the WAN address now. */
const WAN_CHANGES: { daysAgo: number; at: number; reason: WanReason; ipv4: string; prefix: string }[] = [
  { daysAgo: 27, at: 4 * HOUR + 1_212, reason: 'redial', ipv4: '203.0.113.17', prefix: '2001:db8:17::/56' },
  { daysAgo: 19, at: 3 * HOUR + 2_045, reason: 'redial', ipv4: '203.0.113.88', prefix: '2001:db8:88::/56' },
  { daysAgo: 9, at: 15 * HOUR + 610, reason: 'changed', ipv4: '203.0.113.88', prefix: '2001:db8:45::/56' },
  { daysAgo: 3, at: 2 * HOUR + 3_301, reason: 'redial', ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' },
];

/** The history oldest first: the first look when the plugin started, then the changes (fixed per day). */
export function wanAddressRecords(ctx: Ctx): DemoWanAddress[] {
  const since = ctx.state.agent.dataSince;
  const today = Math.floor(ctx.now / DAY) * DAY;
  return [
    { ts: since + 41, reason: 'initial' as const, ipv4: '198.51.100.23', prefix: '2001:db8:23::/56' },
    ...WAN_CHANGES.map((c) => ({ ts: today - c.daysAgo * DAY + c.at, reason: c.reason, ipv4: c.ipv4, prefix: c.prefix })),
  ].filter((r) => r.ts >= since && r.ts < ctx.now);
}

/** routelinkd writes the event once the change has settled (60 s); the first record has none. */
export const wanAddressEvents = (ctx: Ctx, from: number, to: number) =>
  wanAddressRecords(ctx)
    .filter((r) => r.reason !== 'initial')
    .map((r) => ({ ts: r.ts + 60, type: 'wan_address', value: r.reason === 'redial' ? 1 : 2 }))
    .filter((e) => e.ts >= from && e.ts < to && e.ts < ctx.now);

function wanAddresses(ctx: Ctx, p: Record<string, unknown>) {
  const { start, end } = range(p);
  return {
    records: wanAddressRecords(ctx)
      .filter((r) => r.ts >= start && r.ts < end)
      .reverse(),
  };
}
```

同一文件 `diagAgentHandlers` 里 `'routelink.outages': installed(outages),` 之后加：

```ts
  'routelink.wan_addresses': installed(wanAddresses),
```

`demo/agent.ts`：

1. import 改为 `import { LATENCY_RETENTION, wanAddressEvents, wanEvents } from './diag';`
2. `DEMO_CAPABILITIES` 改为：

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
];
```

3. `eventList` 里 `out.push(...wanEvents(ctx, from, to));` 之后加 `out.push(...wanAddressEvents(ctx, from, to));`
4. `EVENT_TYPES` 末尾 `'quota_reset',` 之后加 `'wan_address',`。

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/api/connection/demo`
Expected: PASS（包括 `contract.test.ts` 等原有契约测试）。

- [ ] **Step 5: 提交**

```bash
scripts/verify.sh src/api/connection/demo
git add src/api/connection/demo/diag.ts src/api/connection/demo/agent.ts src/api/connection/demo/diag.contract.test.ts
git commit -m "feat(demo): WAN address history on the demo router"
```

---

### Task 10: AI 脱敏处理 IPv6 地址和前缀

**Files:**
- Modify: `src/ai/redact.ts`
- Test: `src/ai/redact.test.ts`

**Interfaces:**
- Produces: `export function isIpv6(s: string): boolean`；`maskIp` 对 IPv6 按展开后的前 3 组输出；`scrubText` 处理 IPv6 地址和 `/长度` 前缀。

- [ ] **Step 1: 写失败的测试**

`redact.test.ts` 的 import 加 `isIpv6`，`describe('masking')` 里加：

```ts
  it('keeps three groups of an IPv6 address even when "::" is among them', () => {
    expect(maskIp('2001:db8::1')).toBe('2001:db8:0::*');
    expect(maskIp('2001:0db8:0001:ff00::')).toBe('2001:db8:1::*');
  });

  it('tells IPv6 addresses from clock times and MAC addresses', () => {
    for (const s of ['2001:db8::1', '::1', 'fe80::1', '2001:db8:1:2:3:4:5:6']) expect(isIpv6(s)).toBe(true);
    for (const s of ['12:34:56', 'f2:4c:1d:7e:3a:91', 'F2:4C:1D:', '1:2:3:4:5:6:7:8:9', '1::2::3']) {
      expect(isIpv6(s)).toBe(false);
    }
  });
```

`describe('what goes out')` 里加：

```ts
  it('scrubs IPv6 addresses and the WAN prefix in log lines (plan F)', () => {
    const line =
      'odhcp6c[1234]: got prefix 2001:db8:1:ff00::/56 on pppoe-wan, address 2001:db8:abcd::1, router fe80::1 at 12:34:56';
    expect(scrubText(line, DEFAULT_PRIVACY)).toBe(
      'odhcp6c[1234]: got prefix 2001:db8:1::* on pppoe-wan, address 2001:db8:abcd::*, router fe80::1 at 12:34:56',
    );
    expect(scrubText(line, off({ mask: false }))).toBe(line);
    expect(scrubText(line, off({ ips: false }))).toBe(
      'odhcp6c[1234]: got prefix [ip] on pppoe-wan, address [ip], router [ip] at 12:34:56',
    );
    // MACs are handled first and stay as they were
    expect(scrubText('f2:4c:1d:7e:3a:91 at 2001:db8::5.', DEFAULT_PRIVACY)).toBe('F2:4C:1D:**:**:** at 2001:db8:0::*.');
  });
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/ai/redact.test.ts`
Expected: FAIL（`isIpv6` 不存在；`maskIp('2001:db8::1')` 得到 `2001:db8:::*`；日志里的 IPv6 原样输出）。

- [ ] **Step 3: 写实现**

`redact.ts`：在 `const IPV4 = …` 之后加：

```ts
/** IPv6-looking runs (at least two colons) with an optional "/len"; isIpv6 decides. No lookbehind (Hermes). */
const IPV6 = /(^|[^0-9a-z:.])((?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})(\/\d{1,3})?(?![0-9a-z:])/gi;

/** A complete IPv6 address: eight groups, or fewer around a single "::". Clock times and MACs are not. */
export function isIpv6(s: string): boolean {
  const halves = s.split('::');
  if (halves.length > 2) return false;
  const groups = halves.flatMap((h) => (h ? h.split(':') : []));
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false;
  return halves.length === 2 ? groups.length <= 7 : groups.length === 8;
}

/** The eight groups of an IPv6 address, "::" expanded, leading zeros dropped. */
function ipv6Groups(ip: string): string[] {
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === undefined ? [] : Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0');
  return [...h, ...fill, ...t].map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}
```

`maskIp` 里的 IPv6 那一行换成：

```ts
  if (ip.includes(':')) return `${ipv6Groups(ip).slice(0, 3).join(':')}::*`;
```

`scrubText` 换成：

```ts
/** Free text (log lines): MACs and addresses follow the same rules as fields. */
export function scrubText(text: string, p: Privacy): string {
  let out = text.replace(MAC, (m) => macOut(m, p) ?? '[mac]');
  out = out.replace(IPV4, (m) => {
    if (m.split('.').some((n) => Number(n) > 255)) return m;
    return ipOut(m, p) ?? '[ip]';
  });
  // IPv6 too: the WAN's prefix shows up in odhcp6c and pppd lines (plan F)
  out = out.replace(IPV6, (m, pre: string, ip: string, len: string | undefined) => {
    if (!isIpv6(ip)) return m;
    const shown = ipOut(ip, p);
    if (shown === undefined) return `${pre}[ip]`;
    return shown === ip ? `${pre}${ip}${len ?? ''}` : `${pre}${shown}`;
  });
  return out;
}
```

- [ ] **Step 4: 运行，确认通过**

Run: `npx jest src/ai`
Expected: PASS（`redact.test.ts`、`tools.test.ts`、`agent.test.ts` 都过；原有的 `maskIp('2001:db8:1234:5678::1')` 仍是 `2001:db8:1234::*`）。

- [ ] **Step 5: 提交**

```bash
scripts/verify.sh src/ai
git add src/ai/redact.ts src/ai/redact.test.ts
git commit -m "fix(ai): mask IPv6 addresses and prefixes in log lines sent to the assistant"
```

---

### Task 11: WAN 接口页的"地址历史"

**Files:**
- Create: `src/features/network/wan-history.ts`
- Create: `src/features/network/wan-history.test.ts`
- Create: `src/features/network/wan-history-screen.test.tsx`
- Create: `src/app/(tabs)/(overview,devices,wireless,network,more)/network/wan-history.tsx`
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx`
- Modify: `src/hooks/agent-queries.ts`
- Modify: `src/features/navigation/catalog.ts`
- Modify: `src/i18n/locales/en/network.json`、`src/i18n/locales/zh-CN/network.json`

**Interfaces:**
- Consumes: Task 8 的 `agentWanAddresses`、`hasWanAddresses`、`WanAddressRecord`；Task 9 的演示数据；`AgentGate`、`AGENT_PAGE`、`useAgentStatus`、`useInvalidateAgent`。
- Produces（Task 12 用）：
  - `src/features/network/wan-history.ts`：`export const wanAddressText = (r: Pick<WanAddressRecord, 'ipv4' | 'prefix'>): string`、`export const isWanInterface = (i: { name: string; hasDefaultRoute: boolean }): boolean`
  - `src/hooks/agent-queries.ts`：`export const WAN_HISTORY_DAYS = 365`、`export const useWanAddresses = (enabled: boolean)`（React Query 结果，`data: WanAddressRecord[]`）
  - 路由 `/network/wan-history`

- [ ] **Step 1: 写纯函数的失败测试**

新建 `src/features/network/wan-history.test.ts`：

```ts
import { isWanInterface, wanAddressText } from './wan-history';

describe('WAN address history helpers', () => {
  it('joins the parts a record has', () => {
    expect(wanAddressText({ ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' })).toBe('203.0.113.45 · 2001:db8:45::/56');
    expect(wanAddressText({ prefix: '2001:db8:45::/56' })).toBe('2001:db8:45::/56');
    expect(wanAddressText({})).toBe('');
  });

  it('knows the WAN interfaces', () => {
    expect(isWanInterface({ name: 'wan', hasDefaultRoute: false })).toBe(true);
    expect(isWanInterface({ name: 'wan6', hasDefaultRoute: false })).toBe(true);
    expect(isWanInterface({ name: 'wwan', hasDefaultRoute: true })).toBe(true);
    expect(isWanInterface({ name: 'lan', hasDefaultRoute: false })).toBe(false);
  });
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npx jest src/features/network/wan-history.test.ts`
Expected: FAIL，`Cannot find module './wan-history'`。

- [ ] **Step 3: 写纯函数**

新建 `src/features/network/wan-history.ts`：

```ts
import type { WanAddressRecord } from '@/api/services/agent-diag';

/** "203.0.113.45 · 2001:db8:1::/56": the addresses of a record, without its reason. */
export const wanAddressText = (r: Pick<WanAddressRecord, 'ipv4' | 'prefix'>): string =>
  [r.ipv4, r.prefix].filter(Boolean).join(' · ');

/** Interfaces whose page links to the address history: the WAN ones, by name or by the default route. */
export const isWanInterface = (i: { name: string; hasDefaultRoute: boolean }): boolean =>
  i.hasDefaultRoute || i.name === 'wan' || i.name === 'wan6';
```

Run: `npx jest src/features/network/wan-history.test.ts`，Expected: PASS。

- [ ] **Step 4: 字符串**

`src/i18n/locales/en/network.json` 最外层对象里 `"adblock": {…}` 之后加（前一项末尾补逗号）：

```json
  "wanHistory": {
    "row": "Address history",
    "title": "WAN address history",
    "listTitle": "Changes",
    "footer": "Recorded by the router plugin whenever the public IPv4 address or the delegated IPv6 prefix changes. Kept for {{days}} days.",
    "empty": "No address recorded yet",
    "noIpv4": "No IPv4 address",
    "reason": {
      "redial": "After a reconnect",
      "changed": "Changed while connected",
      "initial": "Recording started"
    },
    "tooOld": {
      "title": "Update the router plugin",
      "message": "The address history needs router plugin 1.2.0 or later on the main router.",
      "action": "Router plugin"
    }
  }
```

`src/i18n/locales/zh-CN/network.json` 同一位置加：

```json
  "wanHistory": {
    "row": "地址历史",
    "title": "WAN 地址历史",
    "listTitle": "变化记录",
    "footer": "由路由器插件记录：公网 IPv4 地址或委派的 IPv6 前缀变化时记一条，保留 {{days}} 天。",
    "empty": "还没有记录",
    "noIpv4": "没有 IPv4 地址",
    "reason": {
      "redial": "重拨后",
      "changed": "运行中更换",
      "initial": "开始记录"
    },
    "tooOld": {
      "title": "请更新路由器插件",
      "message": "地址历史需要主路由上的路由器插件 1.2.0 或更高版本。",
      "action": "路由器插件"
    }
  }
```

- [ ] **Step 5: 查询 hook**

`src/hooks/agent-queries.ts`：在 `@/api/services/agent` 的 import 之后加 `import { agentWanAddresses } from '@/api/services/agent-diag';`，在 `useAgentEvents` 之后加：

```ts
/** How far back the address history page and the timeline look (the plugin keeps 365 days). */
export const WAN_HISTORY_DAYS = 365;

/** WAN address history of the last year, newest first (plugin 1.2.0, gateway: check hasWanAddresses). */
export const useWanAddresses = (enabled: boolean) =>
  useRouterQuery(
    [AGENT_KEY, 'wan-addresses'],
    (c) => {
      const now = Math.floor(Date.now() / 1000);
      return agentWanAddresses(c, { start: now - WAN_HISTORY_DAYS * 86_400, end: now + 60 });
    },
    { enabled, staleTime: 60_000 },
  );
```

- [ ] **Step 6: 写页面测试（失败）**

新建 `src/features/network/wan-history-screen.test.tsx`：

```tsx
/**
 * The WAN address history page and its row on the interface page, against the demo router (plugin
 * installed, gateway). Navigation chrome is stubbed like in the diagnostics screen tests.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { resetDemoConnection } from '@/api/connection/manager';
import InterfaceScreen from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface]';
import WanHistory from '@/app/(tabs)/(overview,devices,wireless,network,more)/network/wan-history';
import { ActiveRouterProvider } from '@/features/routers/ActiveRouterProvider';
import { initI18n } from '@/i18n';
import { useSettings } from '@/state/settings';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: mockPush }),
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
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

beforeAll(() => {
  initI18n('en');
});

beforeEach(() => {
  resetDemoConnection();
  useSettings.setState({ demoMode: true });
  mockPush.mockClear();
  mockParams = {};
});

it('lists the demo changes newest first with their reasons', async () => {
  await render(wrap(<WanHistory />));
  await waitFor(() => expect(screen.getByText('203.0.113.45')).toBeTruthy());
  expect(screen.getAllByText('203.0.113.88')).toHaveLength(2);
  expect(screen.getByText('After a reconnect · 2001:db8:45::/56')).toBeTruthy();
  expect(screen.getByText('Changed while connected · 2001:db8:45::/56')).toBeTruthy();
  expect(screen.getByText('Recording started · 2001:db8:23::/56')).toBeTruthy();
});

it('links the WAN interface page to the history', async () => {
  mockParams = { iface: 'wan' };
  await render(wrap(<InterfaceScreen />));
  await waitFor(() => expect(screen.getByTestId('iface-wan-history')).toBeTruthy());
  await fireEvent.press(screen.getByText('Address history'));
  expect(mockPush).toHaveBeenCalledWith('/network/wan-history');
});

it('does not offer it on the LAN page', async () => {
  mockParams = { iface: 'lan' };
  await render(wrap(<InterfaceScreen />));
  await waitFor(() => expect(screen.getByText('Addresses')).toBeTruthy());
  expect(screen.queryByTestId('iface-wan-history')).toBeNull();
});
```

Run: `npx jest src/features/network/wan-history-screen.test.tsx`
Expected: FAIL，找不到 `…/network/wan-history`。

- [ ] **Step 7: 地址历史页**

新建 `src/app/(tabs)/(overview,devices,wireless,network,more)/network/wan-history.tsx`：

```tsx
import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { AgentInfo } from '@/api/services/agent';
import { hasWanAddresses } from '@/api/services/agent-diag';
import { AGENT_PAGE, AgentGate } from '@/features/agent/AgentGate';
import { WAN_HISTORY_DAYS, useInvalidateAgent, useWanAddresses } from '@/hooks/agent-queries';
import { useLang, useT } from '@/i18n';
import { EmptyState, ErrorState, Skeleton } from '@/ui/Feedback';
import { ListRow, ListSection } from '@/ui/ListSection';
import { Screen } from '@/ui/Screen';
import { spacing } from '@/ui/theme/tokens';
import { formatDayTime } from '@/utils/dates';

/** The WAN's public addresses over the last year, as the router plugin recorded them (homelab plan F). */
export default function WanHistory() {
  const t = useT();
  const refresh = useInvalidateAgent();
  return (
    <Screen title={t('network:wanHistory.title')} onRefresh={refresh}>
      <AgentGate>{(info) => <WanHistoryContent info={info} />}</AgentGate>
    </Screen>
  );
}

function WanHistoryContent({ info }: { info: AgentInfo }) {
  const t = useT();
  const lang = useLang();
  const nav = useRouter();
  const capable = hasWanAddresses(info);
  const records = useWanAddresses(capable);

  if (!capable) {
    return (
      <EmptyState
        icon="plugin"
        title={t('network:wanHistory.tooOld.title')}
        message={t('network:wanHistory.tooOld.message')}
        action={{ label: t('network:wanHistory.tooOld.action'), onPress: () => nav.push(AGENT_PAGE) }}
      />
    );
  }
  if (records.isError) return <ErrorState error={records.error} onRetry={() => void records.refetch()} />;
  if (!records.data) {
    return (
      <View style={styles.loading}>
        <Skeleton height={44} radius={10} />
        <Skeleton height={44} radius={10} />
      </View>
    );
  }
  return (
    <ListSection
      title={t('network:wanHistory.listTitle')}
      footer={t('network:wanHistory.footer', { days: WAN_HISTORY_DAYS })}>
      {records.data.length ? (
        records.data.map((r) => (
          <ListRow
            key={`${r.ts}-${r.ipv4 ?? ''}-${r.prefix ?? ''}`}
            icon="globe"
            title={r.ipv4 ?? t('network:wanHistory.noIpv4')}
            subtitle={[t(`network:wanHistory.reason.${r.reason}`), r.prefix].filter(Boolean).join(' · ')}
            value={formatDayTime(r.ts, lang, { year: true })}
            testID={`wan-history-${r.ts}`}
          />
        ))
      ) : (
        <ListRow title={t('network:wanHistory.empty')} icon="check" />
      )}
    </ListSection>
  );
}

const styles = StyleSheet.create({
  loading: { gap: spacing.m },
});
```

- [ ] **Step 8: 接口页入口**

`[iface].tsx` 的 import 块换成：

```tsx
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { hasWanAddresses } from '@/api/services/agent-diag';
import { reconnectInterface } from '@/api/services/network';
import { isWanInterface } from '@/features/network/wan-history';
import { useActiveRouter } from '@/features/routers/ActiveRouterProvider';
import { hostOf } from '@/features/routers/login';
import { useAgentStatus } from '@/hooks/agent-queries';
import { useDeviceCounters, useInterfaces, useRouterMutation } from '@/hooks/router-queries';
import { useLang, useT } from '@/i18n';
import { describeError } from '@/ui/errorText';
import { ErrorState, Skeleton } from '@/ui/Feedback';
import { GlassButton } from '@/ui/GlassButton';
import { GlassCard } from '@/ui/GlassCard';
import { InfoGrid } from '@/ui/InfoGrid';
import { ListRow, ListSection } from '@/ui/ListSection';
import { RiskConfirm } from '@/ui/RiskConfirm';
import { HeaderButton, Screen } from '@/ui/Screen';
import { StatusDot } from '@/ui/Status';
import { spacing } from '@/ui/theme/tokens';
import { useToast } from '@/ui/Toast';
import { formatBytes, formatDuration, formatLinkSpeed, protoLabel } from '@/utils/format';
```

`const counters = useDeviceCounters();` 之后加 `const agent = useAgentStatus();`（必须在 `if (!i) return …` 之前）。`const editable = …;` 之后加：

```tsx
  const wanHistory = agent.data?.state === 'ok' && hasWanAddresses(agent.data.info) && isWanInterface(i);
```

地址卡片（`t('network:detail.addresses')` 那个 `GlassCard`）之后加：

```tsx
        {wanHistory ? (
          <ListSection>
            <ListRow
              title={t('network:wanHistory.row')}
              icon="schedule"
              chevron
              onPress={() => nav.push('/network/wan-history')}
              testID="iface-wan-history"
            />
          </ListSection>
        ) : null}
```

- [ ] **Step 9: 搜索目录**

`src/features/navigation/catalog.ts` 的 `DESTINATIONS` 里，`/network/diagnostics/latency` 那一项之后加：

```ts
  {
    title: 'network:wanHistory.title',
    icon: 'schedule',
    path: '/network/wan-history',
    section: 'tabs.network',
    keywords: ['ip', 'ipv6', 'pppoe', '公网', '重拨'],
    ...R,
  },
```

- [ ] **Step 10: 运行，确认通过**

Run: `npx jest src/features/network src/features/navigation src/i18n`
Expected: PASS（`wan-history-screen.test.tsx` 三个用例、`catalog.test.ts`、`i18n.test.ts`）。

- [ ] **Step 11: 提交**

```bash
scripts/verify.sh
git add "src/app/(tabs)/(overview,devices,wireless,network,more)/network/wan-history.tsx" "src/app/(tabs)/(overview,devices,wireless,network,more)/network/[iface].tsx" src/features/network/wan-history.ts src/features/network/wan-history.test.ts src/features/network/wan-history-screen.test.tsx src/hooks/agent-queries.ts src/features/navigation/catalog.ts src/i18n/locales/en/network.json src/i18n/locales/zh-CN/network.json
git commit -m "feat(network): WAN address history page, linked from the WAN interface"
```

---

### Task 12: 时间线里显示变化后的地址

**前提**：E（统一时间线，`docs/superpowers/plans/2026-12-30-homelab-e-timeline.md`）已经合入 `main`，本分支已合并或变基到它之上：`src/features/timeline/text.ts`（`describeItem`、`describeRow`）、`src/features/timeline/TimelineSection.tsx`、`src/features/timeline/RecentActivityCard.tsx`、`src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx` 都在。E 还没合入时这一任务等着，F 的其余部分可以先提 PR。

E 自己对 `wan_address` 只按 `value` 显示"重新拨号后换了地址 / 运行中更换了地址"；这一任务让它在能找到对应记录时带上地址，找不到时保持 E 的文字。

**Files:**
- Modify: `src/features/network/wan-history.ts`、`src/features/network/wan-history.test.ts`
- Modify: `src/i18n/locales/en/network.json`、`src/i18n/locales/zh-CN/network.json`
- Modify: `src/features/timeline/text.ts`、`src/features/timeline/text.test.ts`（E）
- Modify: `src/features/timeline/TimelineSection.tsx`、`src/features/timeline/RecentActivityCard.tsx`（E）
- Modify: `src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx`（E）

**Interfaces:**
- Consumes: Task 8 的 `WanAddressRecord`、`hasWanAddresses`；Task 11 的 `wanAddressText`、`useWanAddresses`；E 的 `TimelineItem`（`ts`、`type`、`value`）、`TimelineRow`、`describeItem(t, item, lang)`、`describeRow(t, row, lang)`、`TimelineSection`；`AppT`。
- Produces:
  - `src/features/network/wan-history.ts`：`export function recordForEvent(event: { ts: number; type: string }, records: readonly WanAddressRecord[]): WanAddressRecord | undefined`、`export function wanAddressEventText(t: AppT, event: { ts: number; type: string }, records: readonly WanAddressRecord[]): string | undefined`
  - E 的函数多一个可选参数：`describeItem(t, item, lang, wanAddresses?: readonly WanAddressRecord[])`、`describeRow(t, row, lang, wanAddresses?: readonly WanAddressRecord[])`；`TimelineSection` 多一个可选 prop `wanAddresses?: readonly WanAddressRecord[]`

- [ ] **Step 1: 写 F 侧的失败测试**

`wan-history.test.ts`：顶部 import 改为

```ts
import { i18n, initI18n, type AppT } from '@/i18n';

import { isWanInterface, recordForEvent, wanAddressEventText, wanAddressText } from './wan-history';

const t = () => i18n.t as unknown as AppT;
beforeAll(() => initI18n('en'));
```

末尾加：

```ts
describe('wan_address events', () => {
  const records = [
    { ts: 5_000, reason: 'redial' as const, ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' },
    { ts: 3_000, reason: 'changed' as const, ipv4: '203.0.113.88', prefix: '2001:db8:45::/56' },
    { ts: 1_000, reason: 'initial' as const, ipv4: '198.51.100.23' },
  ];

  it('finds the record an event announced: the newest at or before it, at most ten minutes earlier', () => {
    expect(recordForEvent({ ts: 5_060, type: 'wan_address' }, records)).toBe(records[0]);
    expect(recordForEvent({ ts: 3_000, type: 'wan_address' }, records)).toBe(records[1]);
    expect(recordForEvent({ ts: 3_000 + 601, type: 'wan_address' }, records)).toBeUndefined();
    expect(recordForEvent({ ts: 1_010, type: 'wan_address' }, records)).toBeUndefined(); // initial: no event
    expect(recordForEvent({ ts: 5_060, type: 'wan_up' }, records)).toBeUndefined();
  });

  it('says what the address became, nothing when the record is not there', () => {
    expect(wanAddressEventText(t(), { ts: 5_060, type: 'wan_address' }, records)).toBe(
      'New address after reconnecting: 203.0.113.45 · 2001:db8:45::/56',
    );
    expect(wanAddressEventText(t(), { ts: 3_060, type: 'wan_address' }, records)).toBe(
      'Address changed while connected: 203.0.113.88 · 2001:db8:45::/56',
    );
    expect(wanAddressEventText(t(), { ts: 9_000, type: 'wan_address' }, [])).toBeUndefined();
  });
});
```

Run: `npx jest src/features/network/wan-history.test.ts`
Expected: FAIL，`recordForEvent is not a function`。

- [ ] **Step 2: F 侧实现和字符串**

`wan-history.ts` 改为：

```ts
import type { WanAddressRecord } from '@/api/services/agent-diag';
import type { AppT } from '@/i18n';

/** routelinkd writes a `wan_address` event when the change has settled, about a minute after the record. */
const EVENT_LAG_SEC = 600;

/** "203.0.113.45 · 2001:db8:1::/56": the addresses of a record, without its reason. */
export const wanAddressText = (r: Pick<WanAddressRecord, 'ipv4' | 'prefix'>): string =>
  [r.ipv4, r.prefix].filter(Boolean).join(' · ');

/** Interfaces whose page links to the address history: the WAN ones, by name or by the default route. */
export const isWanInterface = (i: { name: string; hasDefaultRoute: boolean }): boolean =>
  i.hasDefaultRoute || i.name === 'wan' || i.name === 'wan6';

/** The record a `wan_address` event announced: the newest one at or before it, at most ten minutes earlier. */
export function recordForEvent(
  event: { ts: number; type: string },
  records: readonly WanAddressRecord[],
): WanAddressRecord | undefined {
  if (event.type !== 'wan_address') return undefined;
  let best: WanAddressRecord | undefined;
  for (const r of records) {
    if (r.reason === 'initial' || r.ts > event.ts || r.ts < event.ts - EVENT_LAG_SEC) continue;
    if (!best || r.ts > best.ts) best = r;
  }
  return best;
}

/** A `wan_address` event with the addresses it changed to; undefined when the history has no such record. */
export function wanAddressEventText(
  t: AppT,
  event: { ts: number; type: string },
  records: readonly WanAddressRecord[],
): string | undefined {
  const r = recordForEvent(event, records);
  if (!r) return undefined;
  return t(`network:wanHistory.event.${r.reason === 'redial' ? 'redial' : 'changed'}`, {
    address: wanAddressText(r),
  });
}
```

`en/network.json` 的 `wanHistory` 里（`tooOld` 之前）加（措辞和 E 的 `timeline:detail.wanRedial` / `wanChanged` 一致）：

```json
    "event": {
      "redial": "New address after reconnecting: {{address}}",
      "changed": "Address changed while connected: {{address}}"
    },
```

`zh-CN/network.json` 同一位置加：

```json
    "event": {
      "redial": "重新拨号后换了地址：{{address}}",
      "changed": "运行中更换了地址：{{address}}"
    },
```

Run: `npx jest src/features/network/wan-history.test.ts src/i18n`，Expected: PASS。

- [ ] **Step 3: E 的文字函数，失败测试**

E 的 `src/features/timeline/text.test.ts` 里，`describeItem` 那组用例（有 `item('wan_address', { value: 1 })` 的那条）之后加：

```ts
  it('shows the new WAN address when the history has the record (plan F)', () => {
    const wan = [{ ts: 900, reason: 'redial' as const, ipv4: '203.0.113.45', prefix: '2001:db8:45::/56' }];
    expect(describeItem(t(), item('wan_address', { value: 1, group: 'wan' }), 'en', wan)).toBe(
      'New address after reconnecting: 203.0.113.45 · 2001:db8:45::/56',
    );
    // no record (history not loaded, or older than ten minutes before the event): E's own text
    expect(describeItem(t(), item('wan_address', { value: 1, group: 'wan' }), 'en', [])).toBe(
      'New address after reconnecting',
    );
  });
```

（E 的测试里 `item()` 的默认 `ts` 是 1000，记录在 900，相差 100 秒，在 10 分钟以内。）

Run: `npx jest src/features/timeline/text.test.ts`
Expected: FAIL（第一条仍是 E 的 `New address after reconnecting`）。

- [ ] **Step 4: E 的文字函数，实现**

`src/features/timeline/text.ts`：import 区加

```ts
import type { WanAddressRecord } from '@/api/services/agent-diag';
import { wanAddressEventText } from '@/features/network/wan-history';
```

`describeItem` 的签名和 `wan_address` 分支改为：

```ts
/** One event in words: "Joined Wi-Fi · 5 GHz", "Reconnect · 2m 5s". wanAddresses: plan F's history, if loaded. */
export function describeItem(
  t: AppT,
  item: TimelineItem,
  lang: Lang,
  wanAddresses: readonly WanAddressRecord[] = [],
): string {
```

```ts
    case 'wan_address':
      return (
        wanAddressEventText(t, item, wanAddresses) ??
        (v === 1 ? t('timeline:detail.wanRedial') : v === 2 ? t('timeline:detail.wanChanged') : label)
      );
```

`describeRow` 改为：

```ts
/** A row in words: its single event, or the merged types and how many ("Online / Offline ×6"). */
export function describeRow(
  t: AppT,
  row: TimelineRow,
  lang: Lang,
  wanAddresses: readonly WanAddressRecord[] = [],
): string {
  if (row.items.length === 1) return describeItem(t, row.items[0], lang, wanAddresses);
  const labels = row.types.map((type) => t(`timeline:type.${type}`)).join(' / ');
  return t('timeline:merged', { labels, n: row.items.length });
}
```

Run: `npx jest src/features/timeline/text.test.ts`，Expected: PASS（E 原有的用例不受影响：不传第四个参数时行为不变）。

- [ ] **Step 5: 传进列表、时间线页和概览卡片**

`src/features/timeline/TimelineSection.tsx`：import 区加 `import type { WanAddressRecord } from '@/api/services/agent-diag';`；`TimelineSection` 的参数里 `children,` 之前加 `wanAddresses,`，类型里 `children?: ReactNode;` 之前加：

```tsx
  /** Plan F's WAN address history: `wan_address` rows then show the new address. */
  wanAddresses?: readonly WanAddressRecord[];
```

函数体里两处调用改为：

```tsx
    const text = describeRow(t, row, lang, wanAddresses);
```

```tsx
          title={describeItem(t, item, lang, wanAddresses)}
```

`more/timeline.tsx`：import 区加

```tsx
import { hasWanAddresses } from '@/api/services/agent-diag';
```

并把 `@/hooks/agent-queries` 那一行改为 `import { useAgentDevices, useRefreshTimeline, useTimeline, useWanAddresses } from '@/hooks/agent-queries';`。`Content` 里 `const data = timeline.data;` 之后加：

```tsx
  // only when the day has an address change to show
  const wanAddresses = useWanAddresses(hasWanAddresses(info) && !!data?.events.some((e) => e.type === 'wan_address'));
```

`<TimelineSection` 的属性里加 `wanAddresses={wanAddresses.data}`。

`src/features/timeline/RecentActivityCard.tsx`：import 区加 `import { hasWanAddresses } from '@/api/services/agent-diag';`，`@/hooks/agent-queries` 的 import 里加 `useWanAddresses`；`RecentActivity` 里 `const timeline = useTimeline(…);` 之后加：

```tsx
  const wanAddresses = useWanAddresses(
    hasWanAddresses(info) && !!timeline.data?.events.some((e) => e.type === 'wan_address'),
  );
```

把 `const text = describeRow(t, row, lang);` 改为 `const text = describeRow(t, row, lang, wanAddresses.data);`。

设备详情里的时间线（`DeviceTimelineSection`）只有这台设备的事件，没有 `wan_address`，不改。

- [ ] **Step 6: 运行**

Run: `npx jest src/features/timeline src/features/network src/features/overview`
Expected: PASS。然后在演示模式下看一眼（`npm start` + 开发版）：更多 → 时间线，翻到 3 天前那一天，"WAN"组里有一行"重新拨号后换了地址：203.0.113.45 · 2001:db8:45::/56"。

- [ ] **Step 7: 提交**

```bash
scripts/verify.sh
git add src/features/network/wan-history.ts src/features/network/wan-history.test.ts src/i18n/locales/en/network.json src/i18n/locales/zh-CN/network.json src/features/timeline/text.ts src/features/timeline/text.test.ts src/features/timeline/TimelineSection.tsx src/features/timeline/RecentActivityCard.tsx "src/app/(tabs)/(overview,devices,wireless,network,more)/more/timeline.tsx"
git commit -m "feat(timeline): show the new WAN address on address-change rows"
```

---

### Task 13: 文档同步和收尾

**Files:**
- Modify: `docs/superpowers/specs/2026-10-05-routelink-agent-design.md`
- Modify: 本计划文件末尾的执行记录

- [ ] **Step 1: 插件设计同步**

`docs/superpowers/specs/2026-10-05-routelink-agent-design.md`：

1. 第 119 行 `capabilities` 的列举末尾加：`` 1.2.0 起另有 `wan_addresses`（WAN 地址历史，见 `docs/superpowers/plans/2026-12-30-homelab-f-wan-addresses.md`）``。
2. 第 215 行"WAN 事件"一条后面加一条：

```markdown
- **WAN 地址历史**（1.2.0）：公网 IPv4 或委派的 IPv6 前缀变化时记一条（`wan_addr`），变化稳定 60 秒后写入，同时写 `wan_address` 事件（`value`：1 重拨后、2 运行中更换）；保留 365 天。
```

3. 数据文件表（第 270 行 `outages` 之后）加一行：

```markdown
| `wan_addr` | core/series | WAN 地址变化：时间、原因、IPv4、IPv6 前缀（1.2.0） |
```

4. 方法表（第 338 行 `outages` 之后）加一行：

```markdown
| `wan_addresses` | `start`、`end` | WAN 地址历史：时间、原因（redial、changed、initial）、`ipv4?`、`prefix?`（如 `2001:db8:1::/56`）。新的在前，最多 1000 条 | 1.2.0 |
```

5. 第 347 行 `reset` 的说明后补一句：`all` 也清空 WAN 地址历史。
6. 第 450 行 ACL read 列表里 `outages` 之后加 `wan_addresses`。

- [ ] **Step 2: 全量检查**

Run:

```bash
export TMP=E:/tmp/routelink-f TEMP=E:/tmp/routelink-f
scripts/verify.sh
scripts/agent-test.sh
```

Expected: `verify: ok`；ctest `100% tests passed`。

- [ ] **Step 3: 给 G 的交接**

不改 `PKG_VERSION`、不改 `openwrt/RELEASE_NOTES.md`。G 的计划（`docs/superpowers/plans/2026-12-30-homelab-g-anomaly.md` 收尾任务）已经带着 F 的发布说明条目（"WAN address history: every change of the public IPv4 address or the delegated IPv6 prefix is kept for a year …"）；F 实际做出的和那句话不符时（比如入口不在 WAN 接口页），在执行记录里写明，由 G 改那一句。

- [ ] **Step 4: 清理并提交**

```bash
rm -rf E:/tmp/routelink-f
git add docs/superpowers/specs/2026-10-05-routelink-agent-design.md docs/superpowers/plans/2026-12-30-homelab-f-wan-addresses.md
git commit -m "docs: WAN address history in the plugin design"
```

---

## 执行记录（实施过程中填写）

| 项目 | 结论 |
|---|---|
| netifd 的 ubus 事件（Task 7 Step 1） | 在 24.10 测试路由器上 `ifup wan` / `ifup wan6` 只发 `ifdown` 和 `ifup`（ifdown 两次），没有 `ifupdate`；地址变化时也没有。按每次刷新比较的做法（§0.1）不受影响。 |
| `ifup wan` 改地址时的原因（Task 7 Step 3） | `redial`（符合 §0.3）；WAN 不断开时给 wan6 加委派前缀记为 `changed`，记录里保留未变的 IPv4。 |
| 给 G 的发布说明条目（Task 13 Step 3） | G 计划里的那句与实际相符（入口在 WAN 接口页"地址历史"，时间线显示变化后的地址）；另请 G 在发布说明里提一句：交给 AI 的日志里 IPv6 地址和前缀也按隐私设置打码，带 EUI-64 的链路本地地址按 MAC 处理。 |
| 与计划不同 | (1) 用户决定 IPv4 只取带 IPv4 默认路由的 WAN 接口，没有就当作 IPv4 暂时缺失（不再退而取 WAN 区域里的其他接口：光猫管理地址、VPN 客户端会产生假记录）；(2) 跳过 `preferred` 为 0 的委派前缀（平滑换号时旧前缀排在前面会挡住变化）；(3) 时钟回拨：挂起的变化在 `held_until - now > 60` 时立即写入，`now < up_at` 时不判为重拨，守护进程的定时器上限 3600 秒；(4) AI 脱敏额外处理：地址后紧跟冒号、`gw:` 这类前缀、整个 fe80::/10、EUI-64 链路本地地址按 MAC 处理、`::ffff:a.b.c.d` 交给 IPv4 规则；单独的 `::` 不当地址。；(终审) 重启后第一次看到的变化按重拨算（ifup 打标记，不只看 60 秒窗口）；最新一条记录不随 365 天清理删除，App 查最近 10 年；EUI-64 接口标识在任何 IPv6 地址里都按 MAC 处理；无网关的默认路由也算默认路由 |
| 遗留 | 真实 PPPoE + DHCPv6-PD 线路上没测过（实验环境只有静态地址和静态 `ip6prefix`）；23.05、25.12 只在 CI 上编译；`agent-router.sh down` 不删除自定义实例的网络（rl-f-lan / rl-f-wan 需手动删）；`reset all` 后不补记当前地址，但守护进程重启后会写一条 initial（§0.10 与 §0.4 的组合，未改）；网关接口切到 wan6 时重拨可能记为 changed |
