import { StyleSheet, View } from 'react-native';

import { AppText } from '@/ui/AppText';
import { Icon, type IconName } from '@/ui/Icon';
import { useTheme } from '@/ui/theme/ThemeProvider';

import { serviceOf, type Service } from './services';

/** White marks, or black ones on light badges (relative luminance above 0.5). */
export function inkOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l > 0.5 ? '#000000' : '#FFFFFF';
}

/**
 * Badge of a well-known app or service: its colour with a short mark drawn on it (no logos are bundled or
 * fetched). Names the table does not know get a plain `fallback` icon.
 */
export function ServiceIcon({
  host,
  service = serviceOf(host),
  fallback = 'globe',
  size = 28,
  testID,
}: {
  host?: string;
  service?: Service;
  fallback?: IconName;
  size?: number;
  testID?: string;
}) {
  const { colors } = useTheme();
  const box = { width: size, height: size, borderRadius: size * 0.28 };
  if (!service)
    return (
      <View
        style={[styles.box, box, { backgroundColor: colors.fill }]}
        testID={testID}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants">
        <Icon name={fallback} size={size * 0.6} color={colors.textSecondary} />
      </View>
    );
  const chars = [...service.mark].length;
  const fontSize = size * (chars >= 3 ? 0.34 : chars === 2 ? 0.42 : 0.54);
  return (
    <View
      style={[styles.box, box, { backgroundColor: service.color, borderColor: colors.separator }, styles.border]}
      testID={testID ?? `service-${service.id}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <AppText
        weight="700"
        style={[styles.mark, { color: inkOn(service.color), fontSize, lineHeight: fontSize * 1.15 }]}
        numberOfLines={1}
        allowFontScaling={false}>
        {service.mark}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  border: { borderWidth: StyleSheet.hairlineWidth },
  mark: { textAlign: 'center', letterSpacing: -0.3 },
});
