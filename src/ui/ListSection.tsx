import { Children, Fragment, isValidElement, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { LayoutAnimationConfig } from 'react-native-reanimated';

import { AppText } from './AppText';
import { GlassSurface } from './glass/GlassSurface';
import { Icon, type IconName } from './Icon';
import { listEnter, listExit, listReorder } from './motion';
import { TextDetailSheet } from './TextDetailSheet';
import { useTheme } from './theme/ThemeProvider';
import { Toggle } from './Toggle';
import { spacing } from './theme/tokens';

export function ListSection({
  title,
  footer,
  animated,
  children,
}: {
  title?: string;
  footer?: string;
  /**
   * For lists that re-sort or change while shown: rows slide to their new place, fade in and out, and
   * each takes its divider along. Rows need stable keys.
   */
  animated?: boolean;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  const items = rows.map((row, i) => {
    const divider = i > 0 ? <View style={[styles.divider, { backgroundColor: colors.separator }]} /> : null;
    return animated ? (
      <Animated.View key={row.key ?? i} layout={listReorder} entering={listEnter} exiting={listExit}>
        {divider}
        {row}
      </Animated.View>
    ) : (
      <Fragment key={row.key ?? i}>
        {divider}
        {row}
      </Fragment>
    );
  });
  return (
    <View style={styles.section}>
      {title ? (
        <AppText variant="footnote" tone="secondary" style={styles.sectionTitle}>
          {title}
        </AppText>
      ) : null}
      <GlassSurface style={styles.card}>
        {animated ? (
          // Rows that arrive with the list appear as they are: a fade per row, all starting at once on the UI
          // thread, made opening a page stutter. Rows added later still fade in.
          <LayoutAnimationConfig skipEntering>{items}</LayoutAnimationConfig>
        ) : (
          items
        )}
      </GlassSurface>
      {footer ? (
        <AppText variant="footnote" tone="tertiary" style={styles.footer}>
          {footer}
        </AppText>
      ) : null}
    </View>
  );
}

export interface ListRowProps {
  title: string;
  subtitle?: string;
  value?: string;
  icon?: IconName;
  iconColor?: string;
  left?: ReactNode;
  right?: ReactNode;
  chevron?: boolean;
  switchValue?: boolean;
  onSwitch?: (value: boolean) => void;
  onPress?: () => void;
  onLongPress?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** Shown under the title when the row is disabled, e.g. "Requires luci-app-wol". */
  disabledReason?: string;
  /** Small badges under the subtitle; they never squeeze the title column. */
  badges?: ReactNode;
  /**
   * Extra lines for the full-text sheet. The sheet (tap on a row without onPress, long press otherwise)
   * shows title, subtitle, value and these; pass false to turn it off.
   */
  detail?: string[] | false;
  /** For rows that open in place (expandable): the pressable row reports it to screen readers. */
  expanded?: boolean;
  testID?: string;
}

/** Titles longer than this may be cut off even on wide screens. */
const LONG_TITLE = 18;

export function ListRow({
  title,
  subtitle,
  value,
  icon,
  iconColor,
  left,
  right,
  chevron,
  switchValue,
  onSwitch,
  onPress,
  onLongPress,
  destructive,
  disabled,
  disabledReason,
  badges,
  detail,
  expanded,
  testID,
}: ListRowProps) {
  const { colors } = useTheme();
  const [showDetail, setShowDetail] = useState(false);
  const detailLines =
    detail === false || disabled || switchValue !== undefined
      ? []
      : [title, subtitle, value, ...(detail ?? [])].filter((l): l is string => !!l);
  const hasDetail = detailLines.length > 1 || title.length > LONG_TITLE;
  const openDetail = hasDetail ? () => setShowDetail(true) : undefined;
  const press = onPress ?? openDetail;
  const longPress = onLongPress ?? (onPress ? openDetail : undefined);
  const body = (
    <View style={[styles.row, disabled && styles.disabled]}>
      {left ??
        (icon ? (
          <Icon name={icon} size={20} color={iconColor ?? (destructive ? colors.danger : colors.accent)} />
        ) : null)}
      <View style={styles.texts}>
        <AppText variant="body" tone={destructive ? 'danger' : 'primary'} numberOfLines={1}>
          {title}
        </AppText>
        {subtitle || (disabled && disabledReason) ? (
          <AppText variant="footnote" tone="secondary" numberOfLines={2}>
            {disabled && disabledReason ? disabledReason : subtitle}
          </AppText>
        ) : null}
        {badges ? <View style={styles.badges}>{badges}</View> : null}
      </View>
      {value ? (
        <AppText variant="subhead" tone="secondary" numberOfLines={1} style={styles.value}>
          {value}
        </AppText>
      ) : null}
      {right ? <View style={styles.right}>{right}</View> : null}
      {switchValue !== undefined ? (
        <Toggle value={switchValue} onValueChange={onSwitch} disabled={disabled} accessibilityLabel={title} />
      ) : null}
      {chevron ? <Icon name="chevronRight" size={16} color={colors.textTertiary} /> : null}
    </View>
  );
  const sheet = showDetail ? <TextDetailSheet lines={detailLines} onClose={() => setShowDetail(false)} /> : null;
  if (!press && !longPress) return <View testID={testID}>{body}</View>;
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityState={expanded === undefined ? undefined : { expanded }}
        disabled={disabled}
        onPress={press}
        onLongPress={longPress}
        style={({ pressed }) => ({ backgroundColor: pressed ? colors.fill : 'transparent' })}>
        {body}
      </Pressable>
      {sheet}
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.s },
  sectionTitle: { marginLeft: spacing.l },
  card: { paddingVertical: spacing.xs },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 52 },
  footer: { marginHorizontal: spacing.l },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.m,
    paddingHorizontal: spacing.l,
    paddingVertical: spacing.m,
    minHeight: 52,
  },
  texts: { flex: 1, gap: 2 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2 },
  value: { maxWidth: '45%', flexShrink: 1 },
  right: { flexShrink: 0 },
  disabled: { opacity: 0.5 },
});
