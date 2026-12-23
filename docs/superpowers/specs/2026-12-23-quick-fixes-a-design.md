# Quick fixes batch A

Six small, independent fixes from user feedback (2026-12-23). Larger requests (home network check, live resource charts, port details, proxy plugins, Android sheet blur) get their own specs.

## 1. Full text of truncated rows

`ListRow` truncates title (1 line), subtitle (2) and value (1, max 45%). Rows gain a detail sheet showing the full title, subtitle and value, each copyable.

- Rows without `onPress` open it on tap; rows with `onPress` open it on long press (unless they pass their own `onLongPress`).
- Only offered when the row has text that can be truncated (subtitle or value present, or a long title); switch rows are excluded.
- The sheet is a shared `TextDetailSheet` in `src/ui`.

## 2. iOS < 26 fallback

When `isLiquidGlassAvailable()` is false on iOS:

- `HeaderButton` stays a plain icon: in a blurred iOS 18 bar that is the native look.
- The stack header uses `headerBlurEffect: 'systemChromeMaterial'` so content does not show through a transparent bar.

iOS 26 is unchanged.

## 3. Device icon

- Vendor/hostname rules cover Apple, Xiaomi/Redmi, Huawei/Honor, Samsung, OPPO/vivo/realme/OnePlus, cameras, TV boxes, printers, NAS and PC makers.
- `connection: 'wired'` only means "has a lease / neighbour entry but is not in this router's assoc list" (it may be on another AP or a mesh node). The data model and the Wired filter stay as they are, but the icon no longer trusts it: without a name/vendor match, a non-Wi-Fi client gets the generic device icon instead of the ethernet one.

## 8. Disclaimer

A "Disclaimer" section on the About screen (en + zh-CN):

- third-party tool, not affiliated with OpenWrt;
- configuration changes are at the user's own risk;
- AI output is advisory;
- network checks contact third-party services.

## 9. Android dark-mode icon

`scripts/gen-icons.ts` also renders a dark background (`#0E1626`) and a foreground with the brand-blue gradient glyph. A config plugin copies them into `-night` resource directories so the launcher switches icons with the system theme.

## 10. Badge layout

`Badge` never shrinks or wraps (`flexShrink: 0`, one line). The subtitle wraps instead. The same fix applies to every row that has a badge.
