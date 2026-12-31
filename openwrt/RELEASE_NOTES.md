RouteLink router plugin: per-device traffic statistics for OpenWrt 23.05, 24.10 and 25.12, with LuCI
pages and an API for the RouteLink app.

**New in 1.2.0:**
- WAN address history: the plugin records every change of the public IPv4 address and the delegated IPv6 prefix (kept for 365 days; the newest record, the current address, is kept however old it is). The app shows the history under the WAN interface's detail page ("Address history") and the new address on timeline rows.
- Unusual traffic: the plugin flags a device that uses far more than usual in 15 minutes (at least 80 MB and 3.5 times its usual), sends 30 MB or more in an hour (at least 45 % of its traffic) or keeps 150 or more connections open. Push channels can subscribe to it (off by default); `option anomaly '0'` in `/etc/config/routelink` (or LuCI → Settings) switches detection off.
- AI assistant: when the privacy settings mask addresses, IPv6 addresses and prefixes in logs and command output are masked too, and an IPv6 address that embeds a MAC (EUI-64) is treated like a MAC.

**New in 1.1.1:**
- LuCI: pages no longer fail with "… is not a function" after an upgrade when the browser still has the previous version's shared script cached; the page fetches it again and reloads once.
- LuCI: an About section on the Settings page (author, GitHub, email, project and issue links).
- Turning the daemon on or off in `/etc/config/routelink` takes effect on `reload`.

**New in 1.1.0:**
- Home Assistant: publishes router and per-device sensors over MQTT, with auto-discovery (LuCI → Services → RouteLink → Home Assistant, or in the app under More → Router plugin → Home Assistant).
- Arrival / leave notices per device.
- The app can read CPU usage (`/proc/stat`) through the plugin.
- LuCI: access-log app badges, share and timeline charts; charts on the traffic and latency pages; sortable tables and a full pager.

**Easiest:** install it from the RouteLink app (More → Router plugin).

**Manual install** (pick the files for your OpenWrt version and architecture; `manifest.json` lists them):

```sh
# OpenWrt 23.05 / 24.10 (opkg), and 25.12 firmware that kept opkg such as Kwrt (the 25.12 .ipk files)
opkg update
opkg install routelinkd_*.ipk luci-app-routelink_*.ipk luci-i18n-routelink-zh-cn_*.ipk

# OpenWrt 25.12 (apk): trust the RouteLink key first
wget -O /etc/apk/keys/routelink.pem https://tsix2019.github.io/RouteLink/agent/keys/routelink-apk.pem
apk update
apk add routelinkd-*.apk luci-app-routelink-*.apk luci-i18n-routelink-zh-cn-*.apk
```

**Package feed** (updates through LuCI → System → Software): see the "Router plugin" section of the README.

Notes:
- nlbwmon resets the connection counters this plugin reads; stop it (the LuCI page offers a button).
- Hardware offloading and Turbo ACC/SFE bypass connection accounting; software offloading is fine.
