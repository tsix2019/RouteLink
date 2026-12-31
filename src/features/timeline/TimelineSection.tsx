import { useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import type { WanAddressRecord } from '@/api/services/agent-diag';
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
  wanAddresses,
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
  /** Plan F's WAN address history: `wan_address` rows then show the new address. */
  wanAddresses?: readonly WanAddressRecord[];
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
    const text = describeRow(t, row, lang, wanAddresses);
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
        expanded={merged ? expanded : undefined}
        testID={`timeline-row-${row.key}`}
      />,
    );
    if (!expanded) continue;
    row.items.forEach((item, i) => {
      out.push(
        <ListRow
          key={`${row.key}/${i}`}
          left={<View style={styles.indent} />}
          title={describeItem(t, item, lang, wanAddresses)}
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
