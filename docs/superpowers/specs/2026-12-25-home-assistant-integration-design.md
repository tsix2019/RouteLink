# 软路由接入 Home Assistant：方案

日期：2026-12-25。状态：用户确认 HAOS + Mosquitto，按方案 A 做；第一版（只读）已实现，见 §6。目标：让已由 RouteLink 管理的 OpenWrt 软路由（装有 `routelinkd` 插件）把在家状态、流量、外网质量等数据送进 Home Assistant（下称 HA），并在用户愿意时由 HA 控制部分功能。

## 1. 现有基础

### 1.1 routelinkd 已有的数据（ubus 对象 `routelink`，ACL 见 `openwrt/routelinkd/files/routelink.acl.json`）

| ubus 方法 | 可用于 HA 的内容 |
| --- | --- |
| `devices` | 每台设备：MAC、名称/主机名、IPv4/IPv6、`online`、首次/最后出现时间、`trusted`/`watch`/`arrive`/`leave`/`leave_after`、无线接口与信号、今日上下行字节、实时速率、`random_mac` |
| `live` | WAN 实时上下行速率、在线设备数、各设备速率（有"租约"，调用方续约时才 2 秒采样） |
| `summary` / `history` | 任意时间段的总流量与分设备流量 |
| `latency` / `outages` | 各探测目标（网关、223.5.5.5 等）的延迟和丢包；断网记录（原因 `wan_down` / `redial` / `upstream`，含时长） |
| `speedtest_start` / `speedtest_status` | 路由器端测速 |
| `quotas` / `quota_allow` | 流量配额使用情况、临时放行 |
| `stations` / `signal` / `survey` | 本机做 AP 时的无线终端信号、信道繁忙度 |
| `notify_status` / `notify_test` | 推送通道状态 |

在家判断：`neigh.c` 监听内核邻居表（rtnetlink）和 DHCP 租约，**有线和无线设备都能检测**；`rl_devtab_home` 已实现"离开 N 秒才算离家"（默认 600 秒，关注设备可单独设 `leave_after`），开机和时钟跳变后有静默期，不会误报一屋子"到家"。

推送：`config notify` 已支持 webhook、Bark、Server 酱、PushPlus、Telegram、企业微信、钉钉、飞书，事件 `device_new` / `device_watch`（到家/离家）/ `quota` / `outage`，一分钟内合并发送，失败重试 3 次，断网期间暂存。**但 webhook 模板只有 `{title}`、`{body}` 两个占位符**，没有结构化字段（MAC、事件类型等）。

控制：限速（`config limit`，tc）、配额（`config quota`，动作 block = routelinkd 自己的 nftables 表 / limit = 限速）。App 的"禁止上网"走的是另一条路：往 firewall 写 `REJECT` 规则并用 apply-and-confirm（`src/api/services/client-actions.ts`）。

### 1.2 HA 现有的 OpenWrt 接入方式

| 方式 | 内容 | 对本用户的局限 |
| --- | --- | --- |
| 核心集成 OpenWrt (ubus) | 监听 `hostapd.*`，为无线终端建 `device_tracker` | 只认本机 AP 上的无线终端；软路由多半没有 Wi-Fi 或 AP 在别的设备上，有线设备完全看不到；只有在家/离家 |
| 核心集成 OpenWrt (LuCI) | 通过 LuCI RPC 读 ARP/DHCP，建 `device_tracker` | 轮询；只有在家状态，没有流量、延迟 |
| HACS `kvj/hass_openwrt` | ubus over HTTP：无线终端数、mesh、mwan3、WAN 字节、WPS 开关、`openwrt.exec` | 没有分设备流量、没有延迟/断网记录；`exec` 权限过大 |

RouteLink 能补上的：**有线+无线统一的在家检测、分设备速率和用量、外网延迟/丢包/断网、配额与限速、测速**，以及新设备接入等事件。

## 2. 三个方案

### 方案 A：routelinkd 内置 MQTT 桥 + HA MQTT 自动发现（推荐）

routelinkd 作为 MQTT 客户端连到 HA 的 broker（通常是 HA 的 Mosquitto 加载项），用 HA 的 MQTT discovery 发布保留的配置消息，HA 自动生成设备和实体；状态变化时主动推送。

**实体**

路由器（一个 HA 设备，"RouteLink · <主机名>"）：
- `binary_sensor` 外网连通（device_class `connectivity`，来自探测/断网判断）
- `sensor` WAN 下行/上行速率（`data_rate`）、今日总下行/上行（`data_size`，`total_increasing`）
- `sensor` 每个探测目标的延迟（ms）与丢包率（%）
- `sensor` 在线设备数、今日断网次数、最近一次断网时长
- `sensor` 最近测速结果；`button` 开始测速
- `event` 实体：`device_new`、`device_arrive`、`device_leave`、`quota_warn`、`quota_exceeded`、`outage`（HA 自动化直接用）
- 诊断类：插件版本、存储占用、硬件分流警告（流量可能偏低）

每台**选中的** LAN 设备（一个 HA 设备，`connections: [["mac", …]]`，能和其他集成里同 MAC 的设备合并）：
- `device_tracker`（`source_type: router`），`home` / `not_home` 沿用 `rl_devtab_home` 的离家延迟，属性带 IP、主机名、接口、信号
- `sensor` 下行/上行速率、今日用量、（本机做 AP 时）信号 dBm、配额使用率
- 可选控制（默认关闭）：`switch` 禁止上网、`switch` 限速规则启用、`button` 配额放行 1 小时

不选中的设备只计入在线数，不建实体（避免几十个随机 MAC 刷满 HA）。默认暴露"受信任 + 关注"的设备，可改为全部或手选。

**路由器端改动**
- 新模块 `sys/mqtt.c`（libmosquitto 接入 uloop：socket fd + `mosquitto_loop_read/write/misc`）和纯函数模块 `core/hadisc.c`（生成 discovery JSON、主题、状态载荷，可单元测试）。
- UCI：`config mqtt 'mqtt'`：`enabled`、`host`、`port`、`tls`、`username`、`password`、`base_topic`（默认 `routelink`）、`discovery_prefix`（默认 `homeassistant`）、`expose`（`marked` / `all` / `list`）、`control`（默认 `0`）。
- 遗嘱消息 `routelink/<id>/status` = `online`/`offline` 作为所有实体的 availability；订阅 `homeassistant/status`，HA 重启发 `online` 时重发 discovery。
- 推送频率：在家/外网/事件立即发；速率每 `sample_interval`（30 秒）一次，不变不发；用量每分钟一次。不需要 `live` 的 2 秒租约。
- 控制主题 `routelink/<id>/<mac>/<实体>/set`，只在 `control=1` 时订阅，只接受已暴露的设备。
- 新增 ubus `mqtt_status`（连接状态、最近错误、已暴露实体数），ACL 读权限加上它；`info.capabilities` 加 `mqtt`。新增方法是增量的，`RL_API_VERSION` 保持 1。
- 依赖：`+libmosquitto-ssl`（或 nossl，约 60–100 KB）。为不让没用 HA 的用户背依赖，可拆成 `routelinkd-mqtt` 变体或 CMake 开关，待定（见 §5 问题 9）。
- "禁止上网"要统一：建议 routelinkd 增加手动封禁（`config device` 加 `option blocked '1'`），复用已有的 nftables 封禁表（不重载防火墙、即时生效、可撤销），App 也改为读写这一项；或 HA 端只做限速/配额，不做封禁。需要用户拍板。

**App 端改动**
- "更多 → 插件"下新增"Home Assistant"页：broker 地址/端口/账号/TLS、暴露哪些设备、是否允许 HA 控制、连接状态（`mqtt_status`）；密码字段沿用推送通道里 token 的遮挡方式。
- `src/api/services/agent-*.ts` 增加解析与读写；`DemoConnection` 加演示实现；en / zh-CN 文案；LuCI 加 `mqtt.js` 页面。

**HA 端改动**：装 Mosquitto 加载项和 MQTT 集成，给 routelinkd 建一个专用 broker 账号。无需写 HA 代码。

**安全**
- broker 账号专用，Mosquitto ACL 只允许它读写 `routelink/#` 和 `homeassistant/+/routelink_*/#`；HA 侧只有 HA 自己能发 `…/set`。
- 控制默认关闭；开了也只作用于暴露的设备，且只有"禁止上网/限速/放行"这类可撤销动作，不提供重启、执行命令。
- 只走局域网（broker 在 LAN）；TLS 可选，broker 在别的网段时建议开。
- 密码存在 `/etc/config/routelink`，与推送 token 同等对待：只有 root/App 的 rpcd 会话可读。

**工作量**：路由器 4–6 天（含 C 单元测试、ASan），App + LuCI 2–3 天，联调 2 天。

**优点**：实时推送、有线无线都能在家检测、HA 零代码、双向控制、HA 升级基本不影响。**缺点**：必须有 MQTT broker；routelinkd 多一个依赖。

### 方案 B：HACS 自定义集成，HA 轮询 routelinkd 的 ubus（HTTP JSON-RPC）

写一个 Python 集成（`custom_components/routelink`，单独的仓库方便 HACS 安装），配置流程填路由器地址和账号，`DataUpdateCoordinator` 每 30 秒调用 `devices`、`latency`、`outages`、`quotas`，按需调用 `live`。

**实体**：和方案 A 基本相同（device_tracker、速率/用量/延迟传感器、开关和按钮）；事件靠轮询 `events` 比对生成，有延迟。

**路由器端改动**：小。随 routelinkd 附带一个 `routelink-hass` ACL（只读 `routelink` 的查询方法，控制方法另列），并在 rpcd 建一个专用 `hass` 登录（`config login`，存密码哈希）。App 可提供"为 Home Assistant 生成账号"向导，只写 rpcd 的 uci，可撤销。

**App 端改动**：上面的向导（可选）、说明页。

**HA 端改动**：通过 HACS 安装自定义集成。

**安全**：HA 持有路由器 rpcd 账号；ACL 只给 `routelink` 对象，不给 `uci`/`file`/`exec`；uhttpd 只在 LAN 监听，HTTPS 自签证书需在集成里选择是否校验。

**工作量**：集成本身 4–6 天，另需维护一个仓库、跟进 HA 每月版本的 API 变化。

**优点**：不需要 broker；路由器几乎不改。**缺点**：轮询（在家检测慢 30 秒以上，rpcd 会话要续期）；要长期维护 Python 代码；HA 与路由器的接口耦合在 HTTP 会话层。

### 方案 C：新增"Home Assistant webhook"推送通道

在现有推送里加类型 `homeassistant`：URL 为 `http://<HA>:8123/api/webhook/<webhook_id>`，发送结构化 JSON（`event`、`mac`、`name`、`ip`、`duration`、`used`/`limit`、`cause`、`router`）。HA 用 webhook 触发器写自动化；我们可附一个 blueprint 和 trigger-based template 示例。

**实体**：没有原生实体，只有事件：新设备接入、关注设备到家/离家、配额预警/超限、断网恢复。可用模板做出"某人在家"的二值传感器，但状态在 HA 重启后丢失。

**路由器端改动**：`core/notify.c` 加一个类型，约 100 行 + 测试；已有的重试、合并、断网暂存都直接用上。

**App 端改动**：`NOTIFY_TYPES` 加一项，表单只要 URL，文案两套语言。

**HA 端改动**：建自动化，webhook 保持默认 `local_only`。

**安全**：webhook ID 即密钥；`local_only` 只接受局域网请求；不提供任何控制。

**工作量**：1–2 天。

**优点**：最快，零依赖。**缺点**：只有事件没有状态，一分钟合并会延迟；没有流量、延迟传感器，不能控制。

### 对比

| | A MQTT | B HACS 轮询 | C webhook |
| --- | --- | --- | --- |
| 在家检测 | 实时，有线+无线 | 30 秒+ 延迟 | 仅关注设备的到家/离家事件 |
| 流量/延迟传感器 | 有 | 有 | 无 |
| HA 控制 | 有（可关） | 有 | 无 |
| 前提 | MQTT broker | HACS | 无 |
| 路由器改动 | 大 | 小 | 很小 |
| 长期维护 | 低 | 高 | 低 |
| 工作量 | 8–11 天 | 5–7 天 + 维护 | 1–2 天 |

## 3. 推荐

**主方案 A。** 软路由资源充足，HA 装 Mosquitto 加载项只需几分钟；MQTT discovery 是 HA 长期稳定的接口，路由器主动推送最适合在家检测，且 RouteLink 已有的 App、LuCI 配置入口可以直接管理它，不用另维护一个 Python 仓库。

可选地先做 **C 作为第 0 步**（1–2 天）：用户马上就能在 HA 里收到"新设备接入/某人到家/断网恢复"，之后 A 做完仍然有用（不装 broker 的用户也能用）。

若用户确认没有也不想装 MQTT broker，改走 B。

## 4. 分阶段计划（方案 A）

1. **P0（可选）**：webhook 通道 `homeassistant`（方案 C）。
2. **P1 只读**：`core/hadisc` + `sys/mqtt`，路由器设备实体、选中设备的 device_tracker 与传感器、`event` 实体、`mqtt_status`；LuCI 页面。
3. **P2 App**：Home Assistant 设置页、演示模式、文案。
4. **P3 控制**：确定封禁机制后加开关和按钮，默认关闭。
5. **测试**：E: 上用 Docker 跑 HA 容器 + eclipse-mosquitto，路由器用 `scripts/agent-router.sh` 的私有实例（`RL_AGENT_NAME` 等），不碰共享容器；C 单元测试走 `scripts/agent-test.sh`，插件测试加 `test/agent/mqtt.agent.ts`。真实路由器和真实 HA 只在用户同意后测试，每次写入前询问，且只做可撤销的改动，用户自己输入密码，不把真实数据写进仓库。

## 5. 需要用户回答的问题

1. HA 的版本和安装方式：HAOS、Container、Core 还是 Supervised？跑在哪里（单独主机、NAS、还是这台软路由上的虚拟机/Docker）？
2. 已经有 MQTT broker 吗（如 Mosquitto 加载项）？愿意装吗？
3. 软路由的 OpenWrt 版本（24.10 用 opkg，25.x 用 apk）、CPU 架构（x86_64？），已装的 routelinkd 版本；是否开了硬件流量分载（会让流量偏低）。
4. 软路由本身发 Wi-Fi，还是另有 AP / 主路由？（决定有没有信号类实体，也决定 HA 自带的 ubus 集成有没有用）
5. 最关心哪些实体：家人手机的在家状态、分设备速率/用量、外网延迟和断网、在线设备数、测速？
6. 要不要从 HA 控制（禁止上网、限速开关、配额放行）？如果要，"禁止上网"统一成 routelinkd 的封禁表可以吗？
7. 暴露哪些设备：只要标记为受信任/关注的，还是全部，还是逐个挑选？
8. HA 里现在有没有用 OpenWrt (LuCI/ubus) 或其他在家检测集成？（避免同一台手机出现两个 tracker）
9. 能否接受 routelinkd 增加 libmosquitto 依赖，还是希望做成单独的可选包？
10. 实体名称用中文还是英文（默认跟随插件推送语言设置）？
11. 想先要 P0 的 webhook 事件，还是直接做 MQTT？

## 6. 第一版实现（方案 A，只读）

与 §2 的差异和定下来的细节：

- **不依赖 libmosquitto**：routelinkd 自带精简的 MQTT 3.1.1 客户端（`core/mqtt.c` 编解码，`sys/mqtt.c` 在 uloop 里收发；只用 QoS 0，保活 60 秒，断线按 5/10/30/60 秒重连，发送缓冲上限 1 MB）。明文 TCP，没有 TLS，只用于局域网 broker。broker 地址是主机名时用系统解析器（阻塞，dnsmasq 本地很快）。
- **发现与状态**（`core/ha.c` 纯函数，`sys/hass.c` 取数据并发送）：
  - 节点 `routelink_<id>`，id 默认取 LAN 接口 MAC（`option node_id` 可覆盖）。
  - 遗嘱 `<base>/<id>/status` = `offline`；连上后为 `online`。
  - 路由器：外网连通（探测开启时）、WAN 上下行速率（Mbit/s）、今日上下行（MB）、在线设备数、每个探测目标的延迟和丢包（最近 1 分钟 6 次探测）、`event` 实体。
  - 设备：`device_tracker`（`source_type: router`，沿用离家延迟，默认 10 分钟，关注设备用各自的 `leave_after`）、上下行速率、今日用量、本机做 AP 时的信号；属性含 IP、主机名、接口、最后出现时间。HA 设备带 `connections: [["mac", …]]`，`via_device` 指向路由器。
  - 状态每次采样后发送，最多每 10 秒一次；只发变化的内容；全部 retained。
  - 每轮把"应有的 retained 消息"与已发的对比，不再需要的发空消息清除。订阅 `<prefix>/+/<node>/+/config`，把以前运行留下、现在不需要的发现配置也清掉。订阅 `<prefix>/status`，HA 重启（birth `online`）后全部重发。
  - 事件：新设备、关注设备到家/离家、配额预警/超限、断网恢复，立即发到 `<base>/<id>/event`（`event_type` + 详情），不经过推送的一分钟合并。
- **设备范围**：`option devices` = `marked`（受信任或关注，默认）| `watched` | `all`（最多 128 台）| `selected`；`config device` 的 `option ha '1'/'0'` 单独覆盖。
- **接口**：ubus `routelink.mqtt_status`（ACL 读权限），`info.capabilities` 含 `mqtt`，`modules` 在开启时含 `mqtt`。API 版本不变。
- **App**：更多 → 路由器插件 → Home Assistant（开关、服务器、端口、账号、设备范围、高级：主题前缀/发现前缀/路由器 ID、连接状态）；演示模式有模拟实现。单台设备的显示/隐藏暂时只在 LuCI 里设置。
- **LuCI**：服务 → RouteLink → Home Assistant，含单台设备的显示/隐藏。
- **测试**：`tests/test_mqtt.c`、`tests/test_ha.c`（ASan/UBSan）；用 Docker 测试路由器 + Mosquitto 端到端验证了连接、发现、状态、事件、重启时的离线/在线和遗留实体清理；Home Assistant Core 2026.12.3 接收全部发现配置无警告，生成路由器设备、各设备的 device_tracker 和传感器，新设备事件带详情到达 event 实体；App 有服务和界面测试。

没做的（下一步）：HA 端的控制（禁止上网、限速开关、配额放行、测速按钮），要先定"禁止上网"统一用哪种机制（§2 方案 A 最后一点）；TLS；App 设备详情页里的单台设备显示/隐藏。
