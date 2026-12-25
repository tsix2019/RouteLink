# Large screens, foldables and back navigation

Three requests from user feedback (2026-12-25): adapt the app to Android tablets, Android foldables, iPad and the iPhone Fold; make back return to the page a link was opened from; tidy the More tab, which had grown to 29 rows.

## 1. Back navigation: shared tab routes

**Cause.** Each tab had its own stack. About 30 links open a page that lives in another tab (the overview's traffic card, a device's speed limit and quota, the plugin page's traffic rules, the speed test's Wi-Fi tools, the device sheet's rows). Such a link switched tabs and, with `withAnchor`, put the other tab's root underneath, so back went to that root instead of the page the user came from.

**Fix.** The tabs share one route group, `src/app/(tabs)/(overview,devices,wireless,network,more)/` (Expo Router array groups). Every page exists in every tab's stack and is pushed onto the tab on screen; URLs have no group in them and stay as they were (`/network/traffic`). Each group's `anchor` is its own root page.

`src/features/navigation/tabs.ts` holds the rules:

| From | To | How |
|---|---|---|
| a page in a tab | any page | `push(path)`: opens on this tab, back returns here |
| anywhere | a tab's root (switch tabs) | `tabHref(tab)`, e.g. `/(devices)/devices`; a bare `/devices` would push the list onto the current tab |
| a sheet or full-screen page of the root stack | a tab page | `useOpenPage()`: closes the sheet, pushes onto the tab under it (pushing from the sheet would stack a second copy of the tabs above it) |
| notifications, widgets, the demo link, cold deep links | a tab page | `homeHref(path)`: the page's own tab, its root underneath (`+native-intent.tsx`) |

The full-screen assistant keeps pushing its settings page above itself, so back returns to the conversation. Resetting after adding a router uses `FRESH_START` (the overview group's root).

## 2. More tab

29 rows become four groups and two new pages:

- **Router**: System, Services & Software (new page: services, processes, scheduled tasks; packages, storage, LEDs), Security Check, Logs, Plugin
- **Tools**: AI Assistant, SSH Terminal, Wake on LAN
- **Maintenance**: Backup, Firmware Upgrade, Reboot, Factory Reset
- **App**: Routers, App Settings (new page: general (language, appearance, refresh, reduce transparency), notifications & widgets, privacy & AI (App Lock, AI provider), advanced (network check, demo mode)), About

A search at the top (the iOS navigation-bar search; a field on Android) finds any page in the app from a catalog (`src/features/navigation/catalog.ts`): titles match in both languages, plus keywords (vpn, ssh, cron). Router pages are left out without a router, the widgets page off Android.

## 3. Large screens

**Window classes** (`src/ui/layout/windowClass.ts`), Material 3's breakpoints: compact < 600 dp, medium 600–839, expanded ≥ 840. Layout follows the window, not the device (an iPad app in a narrow split is compact). "Large" (shorter side ≥ 600) screens turn freely; phones stay upright (the terminal still turns).

**iPhone Fold**: its unfolded 4:3 inner screen is a medium/expanded window and gets the same layouts; iOS has no fold API, so it gets no posture features.

| | Phone | Medium / expanded |
|---|---|---|
| Android tabs | floating bar on tab roots | glass rail at the left, on every page |
| iPad tabs | — | top tab bar that can become a sidebar (`sidebarAdaptable`), on every page |
| Pages | full width | readable width (720) centred; `wide` pages (tab roots, overview) up to 1280 in `Columns` |
| Columns | one | as many 340 dp columns as fit, up to three; cards dealt left to right |
| Android sheets | bottom panel | centred card, up to 560 wide |
| Devices | list, detail in a sheet | expanded: list (≈40 %) and the chosen device side by side |

**Foldables** (`src/ui/layout/posture.ts`, `FoldPosture.kt` with Jetpack WindowManager 1.5.1, the version React Native uses): the module reports the fold's state, orientation, whether it separates the window, and its bounds in dp (`onFoldPosture`, `getFoldPosture`).

- **Book** (half open, fold upright) and **dual** (flat, separating, e.g. two screens): `Columns` uses exactly two columns with the gap over the hinge; the device list and detail meet at the fold.
- **Tabletop** (half open, fold across): the overview becomes a router console. Live traffic fills the upper half with a tall chart, nothing sits on the fold, and the status cards, today's traffic and quick actions scroll in the lower half.
- A seamless foldable opened flat is just a tablet.

## 4. Testing

- `src/features/navigation/tabs.test.tsx`: the shared routes in a router of the app's shape — cross-tab link and back, tab switch, a sheet's row, cold links.
- `catalog.test.ts`: every catalog entry is a real route with texts in both languages; search order and filters.
- `src/ui/layout/layout.test.tsx`: window classes, posture reading, column dealing, the hinge gap.
- Android emulators: a tablet and a foldable (fold postures from the emulator's controls). iPad and the iPhone Fold cannot be built on this Windows machine; they rely on the shared code paths and tests.
