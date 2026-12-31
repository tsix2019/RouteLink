import type { WanAddressRecord } from '@/api/services/agent-diag';
import { bandOfFreq } from '@/api/services/clients';
import { wanAddressEventText } from '@/features/network/wan-history';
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

/** One event in words: "Joined Wi-Fi · 5 GHz", "Reconnect · 2m 5s". wanAddresses: plan F's history, if loaded. */
export function describeItem(
  t: AppT,
  item: TimelineItem,
  lang: Lang,
  wanAddresses: readonly WanAddressRecord[] = [],
): string {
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
      return (
        wanAddressEventText(t, item, wanAddresses) ??
        (v === 1 ? t('timeline:detail.wanRedial') : v === 2 ? t('timeline:detail.wanChanged') : label)
      );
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
