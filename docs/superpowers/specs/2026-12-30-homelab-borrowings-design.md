# 借鉴 homelab-os 的七项改进：方案

日期：2026-12-30。状态：用户已确认 A–G 的设计（本文），待写实施计划。

来源：[imetn/homelab-os](https://github.com/imetn/homelab-os)（MIT，Go 网关程序 + 网页）。只借思路和阈值，不搬代码；实现照 RouteLink 现有分层（界面 → hooks → `src/api/services` → 协议 → `RouterConnection`），每项都要有演示模式实现（`src/api/connection/demo/`）和中英文字符串。

## 0. 总体

| | 子项目 | 改动侧 | 依赖 |
| --- | --- | --- | --- |
| A | 仓库卫生测试 + 不编造数据测试 | 测试（及其暴露出的数据修正） | 无 |
| B | 对外暴露面 + UPnP 映射 | App | 无 |
| C | DHCP 台账 | App | 无 |
| D | 设备 + 域名连通性诊断 | App | 无（插件可选） |
| E | 统一时间线 | App | 先用现有事件；F、G 合入后补上新事件类型 |
| F | WAN 地址变化记录 | 插件 1.2.0 + App | 无 |
| G | 流量异常检测 | 插件 1.2.0 + App | 无 |

做法：B–E 在 App 侧解析路由器原始数据，没装插件也尽量可用；只有离线也要持续记录的 F、G 放进 routelinkd。每个子项目单独计划、单独 PR。F 和 G 都改 `core/events.h`、`sys/api.c` 和 ACL，按顺序做（先 F 后 G），插件版本 1.2.0 在两者都合入后发布。

能力判断：插件 `info` 的 `capabilities` 新增 `wan_addresses` 和 `anomaly`，App 据此显示 F、G 的入口；不改 `AGENT_API`（新增方法、新增事件类型都向后兼容，旧 App 把未知事件类型当 `unknown` 忽略）。

## A. 仓库卫生测试 + 不编造数据测试

**仓库卫生** `src/repo-hygiene.test.ts`：对 `git ls-files` 里的文本文件（跳过图片、字体、锁文件、`*.generated.ts`）逐行检查：

- 真实硬件 MAC：首字节低两位为 0（全球唯一、单播），排除 `00:00:…`、`00:11:22…`、`aa:bb…`、字节几乎全相同等明显虚构的；`02:…` 等本地管理地址允许。
- 少见的私网地址：`192.168.x.y` 中 x 不是 0、1、10 之一（与 homelab-os 相同的启发式）；`10.0.2.2`（模拟器宿主）等已知地址允许。
- 个人路径：`C:\Users\<名字>`、`/Users/<名字>`、`/home/<名字>/`。
- 邮箱：域名不是 `example.*`、`test`、`invalid`、`local`，也不是 `noreply@anthropic.com` 这类提交署名。

现有文件命中的，改成虚构值；确需保留的（比如某厂商 OUI 用于识别厂商的表）放进测试顶部的白名单，每条注明原因。

**不编造数据** `src/features/overview/readings.test.ts`（或就近放在对应 service 的测试里）：概览和资源页显示的读数（CPU 占用、温度、内存、WAN 速率、信号）在路由器没给出时必须是 `undefined`，界面显示"—"，不能是 0。先审一遍这些读数用到的 `parse*` 函数，把把缺失值变成 0 的地方改掉，再用测试固定。全局 `num(x) → 0` 的约定不在本次范围。

## B. 对外暴露面 + UPnP 映射

**服务** `src/api/services/exposure.ts`：

- 配置侧：`uci get firewall`，取 `src` 为 `wan`（或 `*`）且启用的 `redirect`（DNAT）和 `target ACCEPT` 的 `rule`；协议展开（`tcpudp` → tcp、udp），端口范围统一写成 `a-b`；带额外限制条件（`src_ip`、`src_mac`、`limit` 等）的标为"受限"。
- 内核侧：`cgiExec(['nft', '-j', 'list', 'ruleset'])`。取 fw4 表中从 WAN 入口跳到的链（`input_wan`、`dstnat_wan`、`forward_wan` 及其跳转）里的 accept / dnat 规则；另外列出非 fw4、挂在 `input` 或 `prerouting` 钩子上的表中的 accept / dnat 规则，来源记为"其他程序"。
- UPnP：`upnpd` 配置的 `upnp_lease_file`（默认 `/var/run/miniupnpd.leases`），用 `cgiRead` 读；行格式 `PROTO:EXTPORT:IP:INTPORT:EXPIRY:DESC`。
- 合并：按（类型、协议、外部端口、目标、内部端口）对齐，每条标 `consistent` | `config-only`（配置有、内核没有：没生效）| `kernel-only`（内核有、配置没有：外部程序添加）。
- 读不到 nft（fw3 或没有 `nft`）时只返回配置侧和 UPnP，标 `kernelChecked: false`，界面注明"无法核对内核规则"。

**撤销 UPnP 映射** `revokeUpnp(conn, mapping)`：有 `luci.upnp` 的 `deleteRule` 就用它；否则删去租约文件里对应那一行，再 `/etc/init.d/miniupnpd restart`（miniupnpd 启动时按租约文件恢复其余映射）。经 `RiskConfirm` 确认，撤销后重新读取。

**界面**：安全体检页（`more/security.tsx`）新增"对外开放"分区，列出每条入口（协议、端口、目标设备名、来源、一致性徽标）；UPnP 行可左滑或点开撤销，端口转发行跳到现有转发编辑页。安全体检的评分规则里，`kernel-only` 记为警告。

**演示**：演示路由器有一条端口转发、一条 UPnP 映射、一条 `kernel-only` 规则。

## C. DHCP 台账

**服务** `src/api/services/dhcp-ledger.ts`，一次批量读取：`uci get dhcp`、`uci get network`、`luci-rpc getDHCPLeases`、`luci-rpc getHostHints`。纯函数 `buildLedger(...)` 按每个启用 DHCP 的 LAN 接口输出：

- 地址池：起始、大小、租期、子网；使用率 = 池内有效动态租约数 / 池大小。
- 地址列表：每个已知地址的来源（静态 / 动态租约 / 只在邻居表里）、MAC、主机名、到期时间。
- 冲突（`danger`）：静态 IP 正被另一个 MAC 的租约或邻居表占用；两条静态分配同一 IP；静态 IP 不在该接口子网内。
- 提示（`info`）：静态 IP 落在动态地址池内。

**冲突检查** `checkStaticIp(ledger, ip, mac)` 复用同一套规则，返回冲突说明或 null。设备详情的"设置静态 IP"（`DeviceDetail.tsx` → `staticIpChanges`）保存前调用，有冲突时显示说明并要求再次确认。

**界面**：LAN 接口页（`network/[iface].tsx`）加"地址分配"一行，进入台账页：每个池一张使用率卡片，下方冲突和提示，再下方地址列表。

## D. 设备 + 域名连通性诊断

回答"这台设备为什么打不开某个网站"。只读，不改配置。

**数据** `src/api/services/reach.ts` 收集 `ReachFacts`；**判断** `src/features/diagnostics/reach.ts` 是纯函数 `diagnoseReach(facts) → { level, conclusion, steps[] }`，每步 `{ id, status: ok | warn | bad | none, summary, evidence[] }`，结论取第一个 `bad`，没有 `bad` 再取第一个 `warn`。

1. **设备**：是否在线；是否被暂停、拉黑（macfilter）、家长控制拦截；插件的限速、配额是否已超限（`quotas`）。
2. **DNS**：有插件且开了 DNS 记录时，`routelink dns {mac, q: 域名}` 取最近 30 分钟的记录，判断 NXDOMAIN、REFUSED / SERVFAIL、被拦截（应答为 `0.0.0.0` / `::`）、FakeIP（`198.18.0.0/15`）。这台设备没有记录、其他设备有时（不带 `mac` 再查一次），步骤标 `none`，其他设备的结果只作为证据列出，不作为结论。没有插件时，在路由器上 `nslookup 域名`，只说明路由器自己能否解析。
3. **连接**：`getConnections`，筛出源地址是这台设备、目的地址是第 2 步解析出的 IP 的连接；有连接但回包字节为 0 判为对端不通（`bad`）；没有连接判为 `none`（设备可能没发起）。
4. **代理**：识别到代理插件时取 `getStatus`、当前节点和延迟；节点超时判 `bad`。OpenClash 另实现可选方法 `ProxyService.connectionsFor?(conn, host)`，从控制器 `/connections` 找出这个域名的连接，给出命中规则和代理链。没有代理插件时整步省略。
5. **出口**：WAN 是否在线；在路由器上 `ping -c 3` 和 `curl -sI --max-time 8` 这个域名（复用 `services/diag.ts` 的 `runTool`）。

**输入**：域名按 `^(?i)[a-z0-9_]([a-z0-9_-]{0,62})(\.[a-z0-9_]([a-z0-9_-]{0,62}))+$` 校验；用户贴 URL 时取主机名。

**界面**：设备详情加"诊断访问…"，弹出输入域名后进入结果页（步骤列表，可展开证据，可分享文本，复用 `diagnostics/diagnose.ts` 的分享格式）；网络诊断工具页加同一入口，先选设备。

**演示**：演示数据里预置一台"DNS 被拦截"的设备和一台正常的设备。

## E. 统一时间线

**数据**：`agentEvents`（全部类型）+ `agentOutages`，F 合入后加 `wan_address` 事件，G 合入后加三种异常事件。不在 App 存副本；保留期跟随插件。

**模型** `src/features/timeline/model.ts`（纯函数）：

- 分组：`presence`（device_new / online / offline）、`wifi`（wifi_connect / disconnect）、`wan`（wan_up / down、断线、地址变化）、`limits`（quota_* 、limit_applied 不显示）、`anomaly`（G）、`system`（daemon_start、time_jump、commit_failed、data_recovered）。
- 合并：同一设备、同一组、相邻且 10 分钟以内的事件合并成一行（"上线 / 下线 ×4"），展开可看明细。
- 分页：按天；跨夏令时用日历日计算（本项目时区固定，但写法不依赖 24 h）。

**界面**：

- 新页面 `more/timeline.tsx`（也能从其他标签推入），顶部组筛选，按设备筛选；每行图标、设备名、描述、时间。
- 概览页"最近动态"卡片：最近 5 行，点进完整页。
- 设备详情：这台设备的时间线（带 `mac` 查询）。
- 没装插件时入口不显示。

## F. WAN 地址变化记录（插件 1.2.0）

**记录**：在 `sys/daemon.c` 处理 netifd `ifup` / `update` 的地方读当前 WAN 接口状态（`network.interface.<wan> status` 的 `ipv4-address` 和 `ipv6-prefix`），与上一条比较，IPv4 或委派前缀（取前缀最长、最先出现的那个，保持稳定）有变化才追加。前缀暂时缺失（拨号过程中常见）不算变化。

**存储**：用 `core/series` 的 32 字节记录，新文件 `wan_addr`：

| 字节 | 内容 |
| --- | --- |
| 0–3 | ts（u32 LE） |
| 4 | 原因：1 = 重拨后（WAN 刚 up），2 = 运行中更换 |
| 5 | IPv6 前缀长度（0 = 无） |
| 6–7 | 保留 |
| 8–11 | IPv4（0 = 无） |
| 12–27 | IPv6 前缀 |
| 28–31 | 保留 |

保留 365 天，按 `series_compact` 清理；同时写一条 `RL_EV_WAN_ADDRESS` 事件（不带地址，`a` 为原因）供时间线计数。纯逻辑（比较、编解码）放 `core/wanaddr.c`，带 CMake 单测。

**接口**：ubus `wan_addresses {start, end}` → `{ records: [{ ts, reason, ipv4?, prefix? }] }`，加入 ACL 的 read 列表；`info.capabilities` 加 `wan_addresses`。

**App**：`agent-diag.ts` 加 `agentWanAddresses` 和解析；WAN 接口页加"地址历史"（时间、IPv4、前缀、原因）；时间线显示地址变化（取对应记录的地址）。`src/ai/redact.ts` 增加规则：交给 AI 的工具结果里去掉这些公网地址。演示：近 30 天 4 次变化。

## G. 流量异常检测（插件 1.2.0）

**检测** `core/anomaly.c`（纯逻辑，CMake 单测），每台设备只保留少量状态：

- 输入：每分钟的分钟级统计关闭时（`rl_agg` 的 close 回调，`internet` 类），每台设备该分钟的 rx、tx；以及 `rl_agg_conns` 的当前连接数。
- 状态：最近 60 分钟逐分钟 rx/tx 的环形缓冲；15 分钟总量的滑动平均（权重约合 24 小时）及已观察的 15 分钟段数；每种异常上次告警时间。
- 规则（阈值取自 homelab-os，写成常量）：
  - **流量突增** `traffic_spike`：最近 15 分钟 ≥ 80 MB，已观察 ≥ 4 段，且 ≥ 平均值 × 3.5（平均值低于 4 MB 时按 4 MB 计）；≥ 6 倍或 ≥ 500 MB 为高危。`a` = 15 分钟字节数。
  - **持续高上行** `upload_high`：最近 60 分钟上行 ≥ 30 MB 且占 ≥ 45%；≥ 200 MB 为高危。`a` = 60 分钟上行字节数。
  - **并发连接偏高** `conns_high`：连接数 ≥ 150。`a` = 连接数。
- 冷却：同一设备同一种异常 1 小时内只报一次。
- 不检测路由器本机和 `ap` 角色下的设备（AP 模式没有完整外网流量）。

**事件与推送**：`events.h` 加 `RL_EV_TRAFFIC_SPIKE`、`RL_EV_UPLOAD_HIGH`、`RL_EV_CONNS_HIGH`。事件记录只有一个 `int64 a`：低 62 位放上面的数值，第 62 位（`1 << 62`）置 1 表示高危；ubus 输出时拆成 `value` 和 `severe` 两个字段，App 不碰位运算。现有事件类型加上 F 的 1 个、G 的 3 个共 20 种，仍在 `type_mask` 的 32 位以内；`notify.h` 加 `RL_NE_ANOMALY` 和订阅位 `RL_NS_ANOMALY = 16`，UCI `list events 'anomaly'`，默认不订阅；中英文推送文案（"<设备> 15 分钟流量 1.2 GB，约为平时的 8 倍"）。

**配置**：`routelink.config` 加 `option anomaly '1'`（检测总开关，默认开）；`info.capabilities` 加 `anomaly`。

**App**：`AgentEventType` 加三种类型；推送设置的订阅项加"流量异常"（默认不勾）；时间线 `anomaly` 组和设备详情显示；插件不支持时不显示。演示：一台设备有一次流量突增。

## 测试

- 所有解析和判断写成纯函数，jest 覆盖：exposure 合并（用录制的 `nft -j` 夹具，放 `test/fixtures`，已脱敏）、UPnP 租约解析、台账冲突、诊断各步骤判断、时间线合并。
- 演示连接的契约测试（`demo/*.contract.test.ts`）覆盖新增调用。
- routelinkd：`core/wanaddr.c`、`core/anomaly.c` 加 ctest，经 `scripts/agent-test.sh` 在 ASan/UBSan 下跑；`test/agent/*.agent.ts` 在插件测试路由器上验证 `wan_addresses` 和事件输出。
- i18n：所有新字符串同时进 `en` 和 `zh-CN`，`i18n.test.ts` 把关。
- 每个 PR 过 `scripts/verify.sh`。

## 计划阶段的修正（2026-12-30）

写实施计划时对照代码和上游源码，以下几处与上文不同，以计划为准：

- **A**：MAC 规则另把"第 4 字节为 00""后三字节等差"视为虚构，否则误报约 50 处。演示 LAN `192.168.8.*`、访客网段 `192.168.3.*` 等进白名单，每条写明原因。读数测试就近放在各 service 测试里；负载也算进"CPU"一项（没有 `/proc/stat` 时资源卡片用它顶替），iwinfo 的 0 dBm 视为没有读数。
- **B**：`luci.upnp` 的方法是 `delete_rule {token}`，`token` 为租约文件行号（从 1 起），撤销前先重读找到当前行号。非 fw4 表里的 `accept` 不构成入口（同一钩子上 fw4 的链照样处理），"其他程序"只列 DNAT。fw4 把 `src '*'` 规则写在 `input` / `forward` 钩子链本身，也要扫。读不到内核规则时每条标第四种状态 `unchecked`；OpenWrt 默认放行（udp 68 / 546 / 500）不列出。读规则用 `/usr/sbin/nft -j -t`。撤销是行右侧按钮，不做左滑。
- **C**：邻居表读 `ip -4 neigh show`（`getHostHints` 分不出"只在邻居表里"）。新增冲突 `static-reserved`（网络地址、广播地址、路由器自身地址）。设置静态 IP 时只有 `danger` 级冲突要求再次确认，落在动态池内仍只是提示。
- **D**：路由器上的 HTTPS 检查用 `httpProbe`（先 `/usr/bin/curl -sI`，没有则 `/bin/uclient-fetch --spider`），不复用 `runTool`。回包字节从 `/proc/net/nf_conntrack`（`grep -F`）读，只支持 IPv4；读不到时退回 LuCI 列表，回包情况标"未知"。没人查过该域名时以路由器自己的 nslookup 为准。MAC 过滤只看主路由。
- **E**：`events` 遇到不认识的 `types` 会整次报 `INVALID_ARGUMENT`，所以时间线不传 `types`，在 App 里过滤；只有按能力确认插件支持时才可传新类型名。断线记录（`wan_down` / `redial` 原因）与 WAN 事件重复，时间线只显示断线一行，隐藏其前后 60 秒内的 WAN 事件。
- **F**：地址在每次 netinfo 刷新时从已有的 `network.interface dump` 读取；变化稳定 60 秒才记录（一次重拨里 IPv4 和前缀先后到达），记录保留首次发现的时间。新增原因 3 `initial`（历史为空时的第一条，不写事件）。`wan_addresses` 的 `reason` 以字符串输出（`redial` / `changed` / `initial`）。AI 脱敏实际改的是 `scrubText`：IPv6 地址和前缀也打码，并修正 `maskIp` 对 `2001:db8::1` 的错误输出。版本号由 G 升。
- **G**：连接数用分钟记录里的 `conns` 峰值。只做 AP 的路由器不检测；网关兼 AP 时照常检测无线设备。事件实际共 19 种。G 不改 ACL（没有新方法）。`conns_high` 没有高危。重启后预热：读最近 6 小时的分钟记录，并从事件日志恢复 1 小时内的冷却。推送给 Home Assistant 的事件也加 `anomaly` 类型。设备上的异常列表放在插件设备流量页 `network/traffic/[mac].tsx`。G 负责把插件和 LuCI 包版本升到 1.2.0。
