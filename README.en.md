<p align="center"><img src="assets/images/icon.png" width="96" alt="RouteLink"></p>

<h1 align="center">RouteLink</h1>

<p align="center"><a href="README.md">中文</a> | <b>English</b></p>

<p align="center">
  <a href="https://github.com/tsix2019/RouteLink/actions/workflows/ci.yml"><img src="https://github.com/tsix2019/RouteLink/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/tsix2019/RouteLink/actions/workflows/ios.yml"><img src="https://github.com/tsix2019/RouteLink/actions/workflows/ios.yml/badge.svg" alt="iOS"></a>
  <a href="https://github.com/tsix2019/RouteLink/actions/workflows/android.yml"><img src="https://github.com/tsix2019/RouteLink/actions/workflows/android.yml/badge.svg" alt="Android"></a>
  <a href="https://github.com/tsix2019/RouteLink/actions/workflows/integration.yml"><img src="https://github.com/tsix2019/RouteLink/actions/workflows/integration.yml/badge.svg" alt="OpenWrt"></a>
  <a href="https://github.com/tsix2019/RouteLink/releases"><img src="https://img.shields.io/github/v/release/tsix2019/RouteLink?include_prereleases&amp;filter=v%2A" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/tsix2019/RouteLink" alt="MIT"></a>
</p>

RouteLink is an app for managing OpenWrt routers, for iPhone, iPad and Android phones, tablets and foldables, in English and Chinese. Website: <https://tsix2019.github.io/RouteLink/?lang=en>

- **iOS 26 look**: native Liquid Glass on iOS (tab bar, navigation bar, sheets); on Android the same iOS 26 design is drawn by the app: a floating glass tab bar, large-title navigation bars, rounded grouped lists.
- **Tablets and foldables**: on iPad, Android tablets and foldables and the iPhone Fold the layout opens up: cards and lists in two or three columns, the device list with the chosen device beside it, a glass side rail for the tabs on Android and a tab bar that turns into a sidebar on iPad. Half fold a foldable like a book and the columns meet at the fold; half fold it with the fold across (tabletop) and the overview becomes a router console, live traffic large on the upper half, status and quick actions on the lower.
- **Auto-discovery**: scans the phone's network for OpenWrt, side routers included; or scan a subnet you name, or type an address.
- **Several routers**: add as many as you like and switch from the capsule in the top-left corner.
- **Traffic per device**: with the router plugin, live rates per device and usage for any period, per day and per month; the app installs the plugin in one tap.
- **Safe changes**: every change goes through OpenWrt's own apply-and-confirm mechanism — if the app can't reach the router afterwards, the router undoes the change after 90 seconds. Anything that can cut connections asks first, with graded risk warnings.
- **SSH terminal**: the router's command line inside the app; you confirm the host key on first connection and the app stops if it ever changes; installs the app's own key on the router in one tap.
- **AI assistant**: ask about your router with your own API key (Claude, OpenAI, DeepSeek, Qwen, or a local Ollama); it asks you before changing anything.
- **Home-screen widgets and alerts**: the current router's state, speed and devices online on your home screen (Android adds five more: speed, devices online, system, WAN and shortcuts, with ↻ to refresh on the spot); a notification when a router can't be reached, comes back, sees a new device, or when a watched device arrives home or leaves, plus a monthly (optionally weekly) traffic summary.
- **App Lock**: lock the app with Face ID, Touch ID or a fingerprint, with the device passcode always available as a fallback.
- **Demo mode**: try everything without a router, against a built-in simulated OpenWrt.
- **Private**: no data collection; the app talks only to the routers you add, to GitHub only when you check for updates, turn on automatic checks or install the plugin, and to the AI provider you choose once you turn the assistant on.

> The app's five milestones (M1–M5) and the router plugin's first phase (P1) are complete; what comes next is in the feature list below.

## Screenshots

All screenshots use demo mode. The iOS ones are taken automatically by CI on an iOS 26 simulator, the Android ones on an Android emulator.

**Light**

| | iOS | Android |
|---|---|---|
| Overview | <img src="docs/screenshots/en/ios-overview-light.png" width="240"> | <img src="docs/screenshots/en/android-overview-light.png" width="240"> |
| Device | <img src="docs/screenshots/en/ios-device-light.png" width="240"> | <img src="docs/screenshots/en/android-device-light.png" width="240"> |
| Wi-Fi | <img src="docs/screenshots/en/ios-wireless-light.png" width="240"> | <img src="docs/screenshots/en/android-wireless-light.png" width="240"> |

**Dark**

| | iOS | Android |
|---|---|---|
| Devices | <img src="docs/screenshots/en/ios-devices-dark.png" width="240"> | <img src="docs/screenshots/en/android-devices-dark.png" width="240"> |
| Network | <img src="docs/screenshots/en/ios-network-dark.png" width="240"> | <img src="docs/screenshots/en/android-network-dark.png" width="240"> |
| More | <img src="docs/screenshots/en/ios-more-dark.png" width="240"> | <img src="docs/screenshots/en/android-more-dark.png" width="240"> |

**Traffic (needs the router plugin)**

| | iOS | Android |
|---|---|---|
| Traffic | <img src="docs/screenshots/en/ios-traffic-light.png" width="240"> | <img src="docs/screenshots/en/android-traffic-light.png" width="240"> |
| Device traffic | <img src="docs/screenshots/en/ios-traffic-device-light.png" width="240"> | <img src="docs/screenshots/en/android-traffic-device-light.png" width="240"> |
| WAN usage | <img src="docs/screenshots/en/ios-wan-dark.png" width="240"> | <img src="docs/screenshots/en/android-wan-dark.png" width="240"> |

**Network and system tools**

| | iOS | Android |
|---|---|---|
| Firewall | <img src="docs/screenshots/en/ios-firewall-light.png" width="240"> | <img src="docs/screenshots/en/android-firewall-light.png" width="240"> |
| Connections | <img src="docs/screenshots/en/ios-connections-dark.png" width="240"> | <img src="docs/screenshots/en/android-connections-dark.png" width="240"> |
| Packages | <img src="docs/screenshots/en/ios-packages-light.png" width="240"> | <img src="docs/screenshots/en/android-packages-light.png" width="240"> |

**More router features**

| | iOS | Android |
|---|---|---|
| Parental control | <img src="docs/screenshots/en/ios-parental-light.png" width="240"> | <img src="docs/screenshots/en/android-parental-light.png" width="240"> |
| Wi-Fi schedule | <img src="docs/screenshots/en/ios-wifi-schedule-dark.png" width="240"> | <img src="docs/screenshots/en/android-wifi-schedule-dark.png" width="240"> |
| WireGuard | <img src="docs/screenshots/en/ios-wireguard-dark.png" width="240"> | <img src="docs/screenshots/en/android-wireguard-dark.png" width="240"> |
| Ad blocking | <img src="docs/screenshots/en/ios-adblock-light.png" width="240"> | <img src="docs/screenshots/en/android-adblock-light.png" width="240"> |
| Firmware upgrade | <img src="docs/screenshots/en/ios-firmware-light.png" width="240"> | <img src="docs/screenshots/en/android-firmware-light.png" width="240"> |

**Terminal, AI assistant and widget**

| | iOS | Android |
|---|---|---|
| SSH terminal | <img src="docs/screenshots/en/ios-terminal-dark.png" width="240"> | <img src="docs/screenshots/en/android-terminal-dark.png" width="240"> |
| AI assistant | <img src="docs/screenshots/en/ios-assistant-light.png" width="240"> | <img src="docs/screenshots/en/android-assistant-light.png" width="240"> |
| Notifications & widget | <img src="docs/screenshots/en/ios-notifications-light.png" width="240"> | <img src="docs/screenshots/en/android-widget-light.png" width="240"> |

More screenshots in [docs/screenshots/en](docs/screenshots/en).

## Features

✅ done　🚧 planned (phase in brackets: M2–M4 are milestones of the app itself, P2–P4 phases of the router plugin and what builds on it)

**Layout and large screens**

- ✅ Large-screen layout (iPad, Android tablets and foldables, iPhone Fold), chosen by window width: pages keep a readable width, the tab pages and the overview lay out their cards and sections in two or three columns; large screens turn with the device (phones stay upright)
- ✅ Devices side by side: on wide screens the device list on the left, the chosen device on the right, no sheet
- ✅ Large-screen navigation: a glass side rail on Android, on every page; on iPad the top tab bar, which can turn into a sidebar; Android sheets become centred cards
- ✅ Foldables: the app knows where the fold is and how the phone is held. Half folded like a book, columns and the device split meet at the fold so nothing sits on the crease; half folded with the fold across (tabletop), the overview becomes a router console to stand on a desk
- ✅ Back: a link to another tab's page (the overview's traffic card, a device's speed limit) opens on the tab you're in, so back returns to where you were; links in sheets close the sheet first
- ✅ Search at the top of More: finds any page in the app by name, in either language, or by keyword (vpn, ssh, cron)

**Overview**

- ✅ System: model, firmware, kernel, host name, uptime
- ✅ Resources: load, memory, storage, temperature (where the router reports it)
- ✅ Internet: protocol, IP, gateway, DNS, connected time
- ✅ Live traffic chart, devices online
- ✅ Reboot, with progress and a check that the router is back
- ✅ Today's traffic card: today's download and upload and the busiest devices (needs the plugin)
- ✅ Wi-Fi QR codes (from the overview and each network's page)
- ✅ Ask AI: opens the AI assistant in one tap

**Devices**

- ✅ One list from DHCP leases, the neighbour table and Wi-Fi stations; online/offline and wired/Wi-Fi filters; search; signal strength; vendor names
- ✅ Rename (stored on the router; names that are valid host names also show up in LuCI and local DNS)
- ✅ Reserve an IP, block internet access, disconnect from Wi-Fi
- ✅ Wake-on-LAN (sent by the router when etherwake is installed, otherwise directly from Android phones)
- ✅ Traffic of one device: curve, totals, peak, online/offline record (needs the plugin)
- ✅ Parental control: block a device's internet by schedule (periods across midnight too); when a period starts, its open connections are cut as well
- ✅ Find unknown devices: scans the whole network group, flags devices you have not trusted yet, block or trust them in one tap; the trusted list lives in the plugin (on the phone without it)
- ✅ In a network group, devices show the access point and band they are on; kicking a device goes to its access point
- ✅ Arrival and leave notices: turned on per device in its details, with how long a device must be gone to count as left (5–60 min) so a dozing phone's Wi-Fi causes no false alarms; with the plugin the router pushes them, without it the app checks in the background

**Wi-Fi**

- ✅ Radios: on/off, channel, channel width, transmit power, country code
- ✅ Networks: name, password, security, hidden, enabled. If your phone is on that network, the app warns you and walks you through rejoining
- ✅ Scan nearby networks
- ✅ Guest network: one-step setup (internet only, guests kept apart), on/off, QR code, delete; on routers that route to the internet themselves
- ✅ MAC filter: allow or block the listed devices, without locking out the phone in use
- ✅ Wi-Fi schedule: off and on again at set times, for all radios or one; the wireless settings stay as they are
- ✅ Network groups: put access points under the main router and manage them as one network; the switcher and the Wireless tab group by router; change the name, encryption and password of a Wi-Fi with the same name everywhere at once
- ✅ Signal monitor: signal, SNR, link rate and retries of every wireless device, live and history charts (history needs the plugin), roaming log, advice
- ✅ Channel scan and advice: channel usage chart and table of nearby Wi-Fi, the least crowded channel (staggered across the access points of a group), switch in one tap
- ✅ Wi-Fi security check: encryption rating, password strength, WPS, management frame protection, client isolation and more; fix in one tap and apply to the Wi-Fi with the same name
- ✅ Roaming & mesh: fast roaming (802.11r/k/v) per Wi-Fi, a consistency check across the access points of the group and one tap to align them all; multi-AP status (channel, width, clients, average signal) with advice (overlapping channels, weak clients, unbalanced load and more); shows 802.11s mesh, usteer and DAWN

**Network**

- ✅ Interfaces with details, reconnect
- ✅ Traffic (needs the plugin): totals and curve for any period (optionally only some hours of each day), ranking by device (internet or LAN), live rates, CSV export; rows glide into place when the sort changes or live rates update
- ✅ Monthly and weekly traffic reports: totals and the change from the previous period, top 5 devices, a per-day chart, new devices; with the plugin also the most looked-up domains and the devices online longest. Without the plugin, nlbwmon and vnstat data are used. Step back through earlier periods and share as text
- ✅ WAN usage (needs the plugin): per day and per month, and this billing period from a monthly reset day
- ✅ WAN settings (DHCP, static, PPPoE, DNS, MTU) and LAN settings (address, DHCP pool; a new address is confirmed there, and undone if the app can't reach it)
- ✅ Routing tables and static routes, live connections (names from the router's reverse DNS), firewall (port forwards, traffic rules, zones), WireGuard status
- ✅ One-tap diagnosis: checks the phone's Wi-Fi, the access point uplink, WAN, upstream, DNS and the internet in turn, then recent stability and Wi-Fi security; a verdict and advice for each, shareable
- ✅ Diagnostic tools: ping, traceroute, nslookup on any router of the group, IPv4 or IPv6, with a summary and the raw output
- ✅ Outage and latency records (plugin): the router keeps probing the next hop and internet targets; latency and loss charts, availability, outages with their cause (redial, WAN down, upstream), CSV export
- ✅ Speed test: on the phone and on the router (plugin), compared to tell Wi-Fi from the line; a local network test between the phone and the router (no plugin needed); live download and upload curves with average and peak; history, and your contracted speed to compare against
- ✅ Remote access: manage Tailscale on the router (log in, start and stop, start at boot, advertise the LAN subnet, offer an exit node, see peers) and ZeroTier (join and leave networks, on/off); a warning first if the app is reaching the router through that VPN
- ✅ VLANs: a ports × VLANs matrix for DSA bridges and swconfig switches; high-risk, and the router rolls a bad change back by itself
- ✅ VPN: WireGuard tunnels and peers with config files and QR codes to export; OpenVPN `.ovpn` import, start and stop
- ✅ DDNS, SQM shaping, ad blocking (adblock-fast or adblock)

**More**

- ✅ Services: start, stop, restart, start at boot
- ✅ System and kernel logs (filter, share)
- ✅ Saved Wake-on-LAN devices
- ✅ More, grouped into router, tools, maintenance and app: services, processes, scheduled tasks, packages, storage and LEDs on a Services & Software page; language, appearance, refresh interval, reduce transparency, notifications, home-screen widgets, App Lock, AI provider, network check and demo mode on an App Settings page
- ✅ Router management (order, edit, delete, certificate)
- ✅ Router plugin: one-tap install, update check, restart, clear data, remove
- ✅ App updates: Android downloads, verifies and installs a new version in the app, iOS opens the release page; an optional daily check (off by default)
- ✅ Processes (stop, reload), packages (search, install, remove), scheduled tasks, LEDs, system (time zone, set the router clock, admin password)
- ✅ Backup and restore, firmware upgrade (online for official OpenWrt and ImmortalWrt releases, or from a file), factory reset. All high-risk: a backup is offered first, a checkbox and the router's name confirm, and a full-screen page asks to keep the power on
- ✅ Online upgrade keeping installed packages: for official OpenWrt, the Attended Sysupgrade server builds the new firmware with your packages, with queue and build progress; the phone downloads and verifies the image before flashing
- ✅ Automatic backups: the configuration is saved to the phone before risky changes, and optionally once a week; the history can be compared (two backups, or one against the current configuration, passwords masked by default), restored and shared
- ✅ Security checkup: WAN input, exposed services, SSH password login, Wi-Fi encryption, WPS, UPnP, end-of-life releases, the router clock and more, scored and ranked by risk; findings that can be fixed safely have a Fix button and a Fix all, applied with apply-and-confirm
- ✅ Storage & Sharing: mount, unmount, mount at boot and safely remove USB and other disks; SMB sharing (ksmbd or Samba 4) with on/off, workgroup and shared folders (read-only, guest access, allowed accounts), with addresses to copy
- ✅ App Lock: unlock with Face ID, Touch ID or a fingerprint, re-locking after a delay you choose; the device passcode is always a fallback; while on, iOS blurs the app switcher and Android hides the Recents thumbnail and blocks screenshots
- ✅ SSH terminal: password or key login, host key confirmed and pinned, a key bar (Esc, Tab, Ctrl, arrows), adjustable font size, finger scrolling, landscape; installs the app's public key on the router in one tap; stays connected in the background (Android shows an "SSH session open" notification) and reconnects once if the connection dropped while away
- ✅ AI assistant: Claude, OpenAI, DeepSeek, Qwen, Ollama or any OpenAI-compatible service, with your own API key; looks up status, devices and logs, and asks you in the chat before changing anything (kick or block a device, change Wi-Fi, add a port forward, restart a service or the router); you choose what is sent and whether it is masked; keeps several conversations per router, which you can search, rename and delete
- ✅ Home-screen widget (iOS, Android): the current router's state, speed and devices online; tap to open the app
  - Six on Android: router status, speed, devices online, system, WAN and shortcuts. ↻ on a widget reads the router in the background (with a saved password), and the system updates them about every half hour. Preview and add them in More → App Settings → Home Screen Widgets
  - Nothing happens when adding one from the app: Xiaomi, vivo, OPPO, Huawei, Honor and similar phones do not let apps add to the home screen until "Home screen shortcuts" is allowed in RouteLink's app permissions; the app says so and opens the settings page. Adding one from the launcher's widget picker always works
- ✅ Background alerts: a router can't be reached, comes back, or sees a new device (per router, needs a saved password); monthly (on by default) and weekly (off by default) traffic report summaries that open the report when tapped
- ✅ Rate limits (plugin): per-device download and upload limits, optionally on some days at some hours only; work with software flow offloading on
- ✅ Data quotas (plugin): daily, weekly or monthly caps per device (monthly with a reset day), a warning at 80%, blocked or slowed down when used up, a temporary pass
- ✅ Destinations and DNS log (plugin, off by default): which addresses and domains a device talks to, searchable DNS queries; a privacy note before switching it on
- ✅ Router push notifications (plugin): new devices, watched devices arriving home or leaving, quota warnings, outages and recoveries, sent by the router itself to a Webhook, Bark, ServerChan, PushPlus, Telegram, WeCom, DingTalk or Feishu; the app need not be running
- ✅ Home Assistant (plugin): the router publishes itself and the chosen devices through MQTT discovery: presence (wired and wireless), rates, today's use, internet connectivity, latency and loss, plus events for new devices, arrivals and departures, quotas and outages; enter an MQTT broker such as Mosquitto in the app or LuCI, nothing to code in Home Assistant
- ✅ Android live monitor: the router's speed and online devices live in the notification shade, an alert when the router goes away; a status bar chip from Android 16 on, for a duration you choose

## Install

- **Android**: download `RouteLink-<version>.apk` from [Releases](https://github.com/tsix2019/RouteLink/releases). Needs Android 8.0 or later on an ARM processor (every phone and tablet on the market). Tablets and foldables get the large-screen layout.
- **iOS**: needs iOS 17 or later (Liquid Glass needs iOS 26), on iPhone or iPad. Not on the App Store. Releases include an unsigned `RouteLink-unsigned.ipa`; sign and install it with your own Apple ID using [AltStore](https://altstore.io), [SideStore](https://sidestore.io) or Sideloadly, or with TrollStore on iOS versions it supports.
  - The IPA carries a home-screen widget extension, so signing it takes two App IDs (a free Apple ID may register 10 every 7 days). The app and the widget share data through the App Group `group.io.github.tsix2019.routelink`, which signing has to replace with one of your account (AltStore and SideStore do it for you). If the widget never shows any data, the App Group was most likely lost in signing; the app itself is not affected.

## Router requirements

- OpenWrt 21.02 or newer with the LuCI web interface. CI tests against OpenWrt **23.05, 24.10 and 25.12**; ImmortalWrt and other derivatives should work too.
- The packages it needs come with LuCI: `rpcd`, `uhttpd-mod-ubus`, `rpcd-mod-luci`, `rpcd-mod-iwinfo`, `rpcd-mod-file`.
- Optional packages:

  | Feature | Package |
  |---|---|
  | Wake-on-LAN sent by the router | `luci-app-wol` (with `etherwake`). LuCI's wake helper is broken on OpenWrt 25.12.5; Android then sends the packet itself |
  | HTTPS | included in recent firmware; on older releases install `luci-ssl` |
  | WireGuard (status, new tunnels and peers) | `luci-proto-wireguard` |
  | OpenVPN | `openvpn-openssl`, `luci-app-openvpn` |
  | DDNS | `ddns-scripts`, `luci-app-ddns`; some providers need their own script, e.g. `ddns-scripts-cloudflare` |
  | SQM shaping | `sqm-scripts`, `luci-app-sqm` |
  | Ad blocking | `adblock-fast` and `luci-app-adblock-fast`, or `adblock` and `luci-app-adblock` |
  | Remote access | `tailscale`, `zerotier` |
  | Storage (mounting disks) | `block-mount`, plus `kmod-usb-storage` and a filesystem driver (e.g. `kmod-fs-exfat`) |
  | SMB sharing | `ksmbd-server` and `luci-app-ksmbd`, or `samba4-server` and `luci-app-samba4` |
  | Fast roaming (802.11r) | full `wpad` or `wpad-basic-mbedtls`; optionally `usteer` or DAWN for client steering |
  | Traffic reports without the plugin | `luci-app-nlbwmon` (per device), `luci-app-vnstat2` (WAN per day) |

- **Self-signed HTTPS certificates**: on first connection the app shows the certificate's fingerprint for you to confirm, then trusts only that certificate. If it ever changes, the app stops and tells you (a reset router — or someone impersonating it).
- **HTTP** works, but the password crosses your network unencrypted; the app marks such routers as "Not encrypted". Turning on HTTPS is recommended.
- The default account is `root`; other rpcd accounts work too. Where an account lacks permission or a package is missing, the feature says so.

## Router plugin

The RouteLink plugin runs on the router. It records what the app needs while it is not open and enforces the rules that have to be on all the time; the app and LuCI (Services → RouteLink) show and set it all:

- what every device uploads and downloads
- signal, link rate and channel busy time of wireless devices (on the main router and on access points; a router that is only an access point runs just this part)
- latency, packet loss and outages, a router-side speed test
- rate limits, data quotas, destinations and DNS log, push notifications


- **How it counts**: connection-tracking counters summed per device MAC, IPv4 and IPv6; accurate with software flow offloading on. In the Docker lab it matches the byte counts of the client's network card exactly.
- **How long**: traffic per minute for 48 hours, per hour for 90 days, per day for 2 years; signal per minute for 7 days, per hour for 30; latency per minute for 7 days, per hour for 90, outages for a year. Data lives in `/etc/routelink` on the router, written once an hour by default on flash (every 10 minutes on other storage), capped at 32 MB, kept across firmware upgrades.
- **Cost**: on x86 (measured in Docker), with 52 devices and 5000 connections, 0.04% of one core and 1.7 MB of memory.
- **Runs on**: OpenWrt 23.05, 24.10 and 25.12, and firmware based on 25.12 that kept opkg (such as Kwrt); x86_64, aarch64 (cortex-a53, cortex-a72, generic), arm (cortex-a7, cortex-a9, cortex-a15), mipsel_24kc, mips_24kc.

**Install**

- **From the app**: More → Router plugin → Install Plugin. Needs the root account and a router that can reach the official OpenWrt package servers (for dependencies). Where GitHub is slow, set a download mirror on the same page.
- **By hand**: download the packages for your release and architecture from [Releases](https://github.com/tsix2019/RouteLink/releases) (`manifest.json` lists them) and install them on the router. `. /etc/openwrt_release; echo $DISTRIB_ARCH` shows the architecture.

  ```sh
  # OpenWrt 23.05 / 24.10, and 25.12 firmware that kept opkg (Kwrt: the 25.12 .ipk packages)
  opkg update
  opkg install routelinkd_*.ipk luci-app-routelink_*.ipk luci-i18n-routelink-zh-cn_*.ipk

  # OpenWrt 25.12: trust the RouteLink signing key first
  wget -O /etc/apk/keys/routelink.pem https://tsix2019.github.io/RouteLink/agent/keys/routelink-apk.pem
  apk update
  apk add routelinkd-*.apk luci-app-routelink-*.apk luci-i18n-routelink-zh-cn-*.apk
  ```

- **As a package feed** (later updates through LuCI's software page). Replace `24.10` and `x86_64` with your release and architecture:

  ```sh
  # OpenWrt 23.05 / 24.10, and 25.12 firmware that kept opkg (with 25.12 in the URL)
  wget -O /etc/opkg/keys/a276fe73982c5f59 https://tsix2019.github.io/RouteLink/agent/keys/a276fe73982c5f59
  echo 'src/gz routelink https://tsix2019.github.io/RouteLink/agent/24.10/x86_64' >> /etc/opkg/customfeeds.conf
  opkg update && opkg install routelinkd luci-app-routelink

  # OpenWrt 25.12
  wget -O /etc/apk/keys/routelink.pem https://tsix2019.github.io/RouteLink/agent/keys/routelink-apk.pem
  echo 'https://tsix2019.github.io/RouteLink/agent/25.12/x86_64/packages.adb' >> /etc/apk/repositories.d/customfeeds.list
  apk update && apk add routelinkd luci-app-routelink
  ```

**Good to know**

- **nlbwmon** resets the connection counters the plugin reads, so totals come out low while both run. The app and LuCI say so and offer to stop it.
- **Hardware offloading** (or Turbo ACC/SFE) hides offloaded traffic from the counters; the plugin warns that totals may be low. Software offloading is fine.
- **Time**: until the router's clock is synchronised, data stays in memory; days and months follow the router's time zone.
- **Limits and quotas**: per-device shaping with tc on the LAN port, blocking with nftables (a table of the plugin's own, the firewall configuration is left alone); blocking cuts the connections already open too. Works with software flow offloading on: within 10% in CI on 23.05, 24.10 and 25.12. Hardware-offloaded traffic is not limited.
- **DNS log**: off by default. When on, the plugin reads only the DNS answers the router sends to LAN devices and keeps them on the router (7 days by default).
- **Push notifications** go from the router straight to the services you set up and name the device and the event; DingTalk and Feishu can be signed.
- **Home Assistant**: entities over MQTT (plain, for a broker on the LAN), found by Home Assistant's MQTT integration.
- **Privacy**: the data stays on your router; the app contacts GitHub only when you check for updates or install the plugin.

**LuCI pages** (Services → RouteLink): Overview, Traffic, Latency, Limits & quotas, Destinations, Push, Home Assistant and Settings. Try them on the [website](https://tsix2019.github.io/RouteLink/?lang=en#plugin) (drawn in the page, with demo data).

## Security and privacy

- Router passwords live only in the system keychain (iOS Keychain / Android Keystore) and are never logged. You can also choose not to save a password and enter it when the app starts.
- You can turn on App Lock (Face ID, Touch ID, fingerprint); automatic backups are kept on the phone only.
- Discovery probes never carry credentials.
- The SSH private key the app creates lives in the keychain and never leaves the phone; only the public key goes on the router.
- The AI assistant is off until you enter your own API key, read what it sends and agree. Then your question and the router data needed to answer it (status, device list, wireless and firewall settings, system log) go to the provider you chose. MAC addresses and public IPs are masked by default, each kind of data can be turned off, and passwords and keys are never sent. Conversations stay on the phone.
- No analytics, no ads; the app contacts no server of its own. Speed tests reach a speed test server (Cloudflare by default); the one-tap diagnosis fetches common connectivity check addresses; an online upgrade that keeps packages sends the router's model, version and installed package list to OpenWrt's official sysupgrade.openwrt.org; GitHub is reached only when you check for updates, turn on automatic checks or install the plugin.
- Test data in this repository comes only from demo mode and throw-away virtual routers (Docker / QEMU), never from real routers.

## Build from source

Requires Node.js 22.

```bash
npm ci
npx expo run:android   # needs the Android SDK and JDK 17
npx expo run:ios       # needs macOS and Xcode 26
```

Tests:

```bash
npm run typecheck && npm run lint && npm test
scripts/dev-router.sh up   # a disposable OpenWrt in Docker
ROUTER_URL=http://127.0.0.1:18080 ROUTER_PASSWORD=routelink-test npm run test:int
```

The router plugin (needs Docker):

```bash
scripts/agent-test.sh                    # daemon unit tests (ASan, UBSan)
scripts/agent-build.sh 24.10.8 x86_64    # build with the OpenWrt SDK into openwrt/out/
scripts/agent-router.sh up && scripts/agent-dev-install.sh && scripts/traffic-lab.sh up
npx jest -c jest.agent.config.js         # accuracy tests
```

## Contributing

The code is layered; lower layers never import upper ones:

```
modules/routelink-native   native module: HTTP (certificate pinning, no cookie jar, no redirects), network info, Wake-on-LAN
src/api/http               HTTP client interface
src/api/ubus               JSON-RPC, login (ubus with LuCI fallback), session renewal, batching
src/api/connection         RouterConnection: real and demo routers
src/api/services           domain services: system, network, devices, Wi-Fi, services, logs… (version differences live here)
src/hooks, src/state       React Query hooks, local state (routers, settings)
src/app, src/features      screens and feature components (expo-router)
src/ui                     iOS 26–style components: glass, lists, sheets, risk confirmation, charts
openwrt/                   the router plugin: routelinkd (C daemon), luci-app-routelink (LuCI pages), feed keys
```

- Design (in Chinese): [docs/superpowers/specs/2026-10-05-routelink-design.md](docs/superpowers/specs/2026-10-05-routelink-design.md)
- M1 plan and execution log (in Chinese): [docs/superpowers/plans/2026-10-05-routelink-m1.md](docs/superpowers/plans/2026-10-05-routelink-m1.md)
- Plugin design (in Chinese): [docs/superpowers/specs/2026-10-05-routelink-agent-design.md](docs/superpowers/specs/2026-10-05-routelink-agent-design.md)
- P1 plan and execution log (in Chinese): [docs/superpowers/plans/2026-10-05-routelink-p1.md](docs/superpowers/plans/2026-10-05-routelink-p1.md)
- M5 design, forms as pages and app updates (in Chinese): [docs/superpowers/specs/2026-10-06-routelink-m5-design.md](docs/superpowers/specs/2026-10-06-routelink-m5-design.md)
- M5 plan and execution log (in Chinese): [docs/superpowers/plans/2026-10-06-routelink-m5.md](docs/superpowers/plans/2026-10-06-routelink-m5.md)

## Acknowledgements

The feature set draws on these open-source OpenWrt apps (features only — none of their code is used):

- [LuCI Mobile](https://github.com/cogwheel0/luci-mobile)
- [OpenWrt Manager](https://github.com/hagaygo/OpenWrtManager)
- [YALA](https://github.com/GiridharSalana/yala)
- [WrtHub](https://github.com/whykang/wrthub-android)
- [WrtPulse](https://github.com/iamvivekkaushik/WrtPulse)

Thanks also to [OpenWrt](https://openwrt.org), [LuCI](https://github.com/openwrt/luci) and [Expo](https://expo.dev).

## License

[MIT](LICENSE)
